package com.eason.nowshare;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Insets;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.http.SslError;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

// Two ways to run the same control panel:
//  - "mac":   the WebView loads the Mac's host panel over Tailscale (the Mac keeps the data).
//  - "phone": the WebView loads the panel bundled in this app; /api calls go to LocalStore on the phone.
public class MainActivity extends Activity {
    // Pages served from the app use this host name. It never reaches the network.
    static final String PHONE_HOST = "nowshare.local";
    private static final String PREFS = "now-share-app";
    private static final String BRIDGE = "NowBridge";
    // Adds a "switch mode" button to the panel header. The nowshare: link is handled natively.
    private static final String ADD_SWITCH =
        "(function(){var t=document.querySelector('.top');if(!t||document.getElementById('switchMode'))return;"
        + "var a=document.createElement('a');a.id='switchMode';a.className='ghost switch-mode';"
        + "a.href='nowshare://setup';a.textContent='手機設定';t.insertBefore(a,t.children[1]||null);})();";

    private SharedPreferences prefs;
    private LocalStore store;
    private NowBridge bridge;
    private WebView web;
    private String macAuthority = "";
    private boolean showingMac;
    private boolean clearHistory;
    // Bumped whenever the screen changes, so a late answer from an old attempt is ignored.
    private int attempt;
    private boolean reconnectOnStart;
    volatile String typedIp = "";
    // Held between reading the Mac's certificate and the owner confirming it.
    private String pendingCode = "";
    private volatile String pendingPin = "";
    private Network network;
    private ConnectivityManager.NetworkCallback networkCallback;
    volatile String setupError = "";
    private static final long SYNC_EVERY_MS = 5 * 60 * 1000L;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable syncTick = new Runnable() {
        @Override
        public void run() {
            HealthUploader.sync(MainActivity.this, null);
            handler.postDelayed(this, SYNC_EVERY_MS);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        store = new LocalStore(this);
        bridge = new NowBridge(this, store);
        buildWeb();

        // Opened from Health Connect's "why does this app read my data" link.
        if ("android.intent.action.VIEW_PERMISSION_USAGE".equals(getIntent().getAction())) {
            load(false, "https://" + PHONE_HOST + "/health.html");
            return;
        }

        String mode = prefs.getString("mode", "");
        if ("mac".equals(mode) && !savedMacUrl().isEmpty()) {
            connectMac(savedMacUrl(), savedMacKey());
        } else if ("phone".equals(mode)) {
            usePhone();
        } else {
            showSetup("");
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (reconnectOnStart) {
            reconnectOnStart = false;
            connectMac(savedMacUrl(), savedMacKey());
        }
        networkCallback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network now) {
                runOnUiThread(() -> {
                    boolean changed = network != null && !network.equals(now);
                    network = now;
                    if (changed && showingMac) connectMac(savedMacUrl(), savedMacKey());
                });
            }
        };
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(networkCallback);
    }

    @Override
    protected void onStop() {
        getSystemService(ConnectivityManager.class).unregisterNetworkCallback(networkCallback);
        // The Mac's panel polls with this phone's key: leave it while the app is away.
        if (showingMac) {
            reconnectOnStart = true;
            showConnecting();
        }
        super.onStop();
    }

    @Override
    protected void onResume() {
        super.onResume();
        HealthUploader.enableIfGranted(this);
        HealthUploader.ensureScheduled(this);
        handler.removeCallbacks(syncTick);
        handler.post(syncTick);
    }

    @Override
    protected void onPause() {
        handler.removeCallbacks(syncTick);
        super.onPause();
    }

    void startHealth() {
        if (!HealthUploader.supported()) return;
        HealthUploader.setStopped(this, false);
        prefs.edit().putBoolean("healthAsked", true).apply();
        String[] wanted = new String[HealthSync.PERMISSIONS.length + 2];
        for (int i = 0; i < HealthSync.PERMISSIONS.length; i++) {
            wanted[i] = HealthSync.permission(HealthSync.PERMISSIONS[i]);
        }
        wanted[HealthSync.PERMISSIONS.length] = "android.permission.health.READ_HEALTH_DATA_IN_BACKGROUND";
        wanted[HealthSync.PERMISSIONS.length + 1] = "android.permission.health.READ_HEALTH_DATA_HISTORY";
        requestPermissions(wanted, 1);
    }

    // The system screen where health access for this app is switched on and off.
    void openHealthSettings() {
        if (!HealthUploader.supported()) return;
        try {
            startActivity(new Intent("android.health.connect.action.MANAGE_HEALTH_PERMISSIONS")
                .putExtra(Intent.EXTRA_PACKAGE_NAME, getPackageName()));
        } catch (ActivityNotFoundException | SecurityException e) {
            try {
                startActivity(new Intent("android.health.connect.action.HEALTH_HOME_SETTINGS"));
            } catch (ActivityNotFoundException | SecurityException missing) {
                HealthUploader.setStatus(this, "這支手機開不了 Health Connect 設定，請到手機的「設定」裡搜尋 Health Connect。");
            }
        }
    }

    void stopHealth() {
        HealthUploader.setStopped(this, true);
        HealthUploader.setEnabled(this, false);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != 1) return;
        boolean granted = HealthUploader.anyPermission(this);
        HealthUploader.setEnabled(this, granted);
        if (granted) HealthUploader.sync(this, null);
        else {
            HealthUploader.setStatus(this, "沒有取得任何授權。按「開啟授權設定」→ 應用程式權限 → 分享控制台，把項目打開。");
            HealthUploader.sync(this, null); // reports the refusal to the Mac
        }
    }

    String savedMacUrl() {
        return prefs.getString("macUrl", "");
    }

    String savedMacKey() {
        return prefs.getString("macKey", "");
    }

    private String savedPin() {
        return prefs.getString("macPin", "");
    }

    boolean paired() {
        return savedMacUrl().startsWith("https://") && !savedMacKey().isEmpty() && !savedPin().isEmpty();
    }

    String savedIp() {
        String url = savedMacUrl();
        if (url.startsWith("http")) return String.valueOf(Uri.parse(url).getHost());
        try {
            return new org.json.JSONObject(new String(readAsset("defaults.json"), StandardCharsets.UTF_8)).optString("ip", "");
        } catch (IOException | org.json.JSONException e) {
            return "";
        }
    }

    // Step 1: read the Mac's certificate and let the owner compare its safety code.
    void pair(String ip, String code) {
        typedIp = ip;
        pendingCode = code;
        int mine = showConnecting();
        new Thread(() -> {
            try {
                String pin = MacLink.readPin(ip);
                runOnUiThread(() -> {
                    if (mine != attempt) return;
                    pendingPin = pin;
                    load(false, "https://" + PHONE_HOST + "/confirm.html");
                });
            } catch (MacLink.Failure e) {
                runOnUiThread(() -> {
                    if (mine == attempt) showSetup(e.getMessage());
                });
            }
        }).start();
    }

    String pendingSafetyCode() {
        String pin = pendingPin;
        return pin.isEmpty() ? "" : MacLink.safetyCode(pin);
    }

    // Step 2: the codes matched, so trade the pairing code for this phone's key over that certificate only.
    void confirmPair() {
        String ip = typedIp, code = pendingCode, pin = pendingPin;
        if (pin.isEmpty()) return;
        pendingPin = "";
        int mine = showConnecting();
        new Thread(() -> {
            try {
                String key = MacLink.pair(ip, code, pin);
                runOnUiThread(() -> {
                    if (mine != attempt) return;
                    prefs.edit().putString("macPin", pin).apply();
                    connectMac(MacLink.baseFor(ip), key);
                });
            } catch (MacLink.Failure e) {
                runOnUiThread(() -> {
                    if (mine == attempt) showSetup(e.getMessage());
                });
            }
        }).start();
    }

    void connectMac(String base, String key) {
        String pin = savedPin();
        if (!base.startsWith("https://") || key.isEmpty() || pin.isEmpty()) {
            showSetup(base.isEmpty() ? "" : "連線改成加密了，請重新配對一次。");
            return;
        }
        prefs.edit().putString("mode", "mac").putString("macUrl", base).putString("macKey", key).apply();
        int mine = showConnecting();
        new Thread(() -> {
            String problem = null;
            try {
                MacLink.check(base, key, pin);
            } catch (MacLink.Failure e) {
                problem = e.getMessage();
            }
            String error = problem;
            runOnUiThread(() -> {
                if (mine != attempt) return;
                if (error != null) {
                    showSetup(error);
                    return;
                }
                macAuthority = String.valueOf(Uri.parse(base).getAuthority());
                web.clearSslPreferences(); // forget approvals made for an earlier certificate
                load(true, base + "/host?key=" + Uri.encode(key));
                // Offer health sync once, right after connecting, so it is not hidden behind a button.
                if (HealthUploader.supported() && !prefs.getBoolean("healthAsked", false)
                        && !HealthUploader.anyPermission(this)) {
                    startHealth();
                }
            });
        }).start();
    }

    // A visible "connecting" page, so waiting never looks like nothing happened.
    private int showConnecting() {
        load(false, "https://" + PHONE_HOST + "/connecting.html");
        return ++attempt;
    }

    void usePhone() {
        attempt++;
        prefs.edit().putString("mode", "phone").apply();
        load(false, "https://" + PHONE_HOST + "/host.html");
    }

    private void showSetup(String error) {
        attempt++;
        setupError = error;
        load(false, "https://" + PHONE_HOST + "/setup.html");
    }

    // The bridge change takes effect on the page load that follows it.
    private void load(boolean mac, String url) {
        showingMac = mac;
        if (mac) {
            web.removeJavascriptInterface(BRIDGE);
        } else {
            web.addJavascriptInterface(bridge, BRIDGE);
        }
        clearHistory = true;
        web.loadUrl(url);
    }

    private void buildWeb() {
        FrameLayout root = new FrameLayout(this);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        // Android 15+ draws apps behind the status bar and keyboard; keep the panel clear of them.
        if (Build.VERSION.SDK_INT >= 30) {
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime()
                    | WindowInsets.Type.displayCutout());
                view.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            });
        }

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        CookieManager.getInstance().setAcceptCookie(true);
        web.setBackgroundColor(getColor(getResources().getIdentifier("wall", "color", getPackageName())));

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!PHONE_HOST.equals(uri.getHost())) return null; // Mac mode: normal network request
                return localResponse(uri.getPath());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme();
                if ("nowshare".equals(scheme)) {
                    showSetup("");
                    return true;
                }
                if (!"http".equals(scheme) && !"https".equals(scheme)) return true;
                if (PHONE_HOST.equals(uri.getHost())) {
                    if (!"/watch".equals(uri.getPath())) return false;
                    openExternal(Uri.parse(store.watchUrl()));
                    return true;
                }
                // Stay inside the Mac's panel; anything else (for example a Piik link) opens in the browser.
                if (showingMac && macAuthority.equals(uri.getAuthority())) return false;
                openExternal(uri);
                return true;
            }

            // The Mac's certificate is self-made, so Android reports it: allow it only if it is the pinned one.
            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                Uri uri = Uri.parse(error.getUrl());
                if (showingMac && macAuthority.equals(uri.getAuthority()) && MacLink.matches(error.getCertificate(), savedPin())) {
                    handler.proceed();
                    return;
                }
                handler.cancel();
                if (showingMac && macAuthority.equals(uri.getAuthority())) showSetup("加密憑證和配對時不同，已中斷連線。請重新配對。");
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (showingMac && request.isForMainFrame()) {
                    showSetup("連不到 Mac。請確認手機和 Mac 在同一個 Wi-Fi，而且 Mac 開著分享控制台。");
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (showingMac && request.isForMainFrame()) {
                    showSetup(response.getStatusCode() == 401
                        ? "配對已失效，請用新的配對碼再配對一次。"
                        : "Mac 回應錯誤（" + response.getStatusCode() + "）。");
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (clearHistory) {
                    view.clearHistory();
                    clearHistory = false;
                }
                if (!url.endsWith("/setup.html") && !url.endsWith("/connecting.html") && !url.endsWith("/confirm.html")) {
                    view.evaluateJavascript(ADD_SWITCH, null);
                }
                // The Mac's pages get no clipboard access here: paste with a long press instead.
                if (showingMac) {
                    view.evaluateJavascript("var p=document.getElementById('pasteLink');if(p)p.hidden=true;", null);
                }
            }
        });
    }

    private void openExternal(Uri uri) {
        String scheme = uri.getScheme();
        if (!"http".equals(scheme) && !"https".equals(scheme)) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException ignored) {
            // No browser installed.
        }
    }

    @Override
    public void onBackPressed() {
        String url = web.getUrl();
        if (web.canGoBack()) {
            web.goBack();
        } else if (url != null && url.endsWith("/setup.html")) {
            super.onBackPressed();
        } else {
            showSetup("");
        }
    }

    // Serves the bundled panel for the phone origin. HTML pages get the phone shim.
    private WebResourceResponse localResponse(String path) {
        String p = (path == null || path.equals("/")) ? "/index.html" : path;
        if (p.equals("/host")) p = "/host.html";
        if (!p.matches("/[a-z0-9.\\-]+")) return notFound();
        String name = p.substring(1);
        try {
            byte[] bytes = readAsset(name);
            if (name.endsWith(".html")) bytes = injectShim(bytes);
            return new WebResourceResponse(mimeOf(name), "utf-8", new ByteArrayInputStream(bytes));
        } catch (IOException e) {
            return notFound();
        }
    }

    private byte[] injectShim(byte[] html) throws IOException {
        String shim = new String(readAsset("shim.js"), StandardCharsets.UTF_8);
        String page = new String(html, StandardCharsets.UTF_8);
        page = page.replace("</head>", "<script>" + shim + "</script></head>");
        return page.getBytes(StandardCharsets.UTF_8);
    }

    private byte[] readAsset(String name) throws IOException {
        try (InputStream in = getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    private static String mimeOf(String name) {
        if (name.endsWith(".html")) return "text/html";
        if (name.endsWith(".js")) return "application/javascript";
        if (name.endsWith(".css")) return "text/css";
        if (name.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    private static WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, new ByteArrayInputStream(new byte[0]));
    }
}
