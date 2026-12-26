package com.eason.nowshare;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.webkit.JavascriptInterface;

import org.json.JSONException;
import org.json.JSONObject;

// Only attached while a page bundled in the app is showing; the Mac's pages never see it.
public final class NowBridge {
    private final MainActivity activity;
    private final LocalStore store;

    NowBridge(MainActivity activity, LocalStore store) {
        this.activity = activity;
        this.store = store;
    }

    // Phone-mode API. Returns JSON: {"status": 200, "body": "..."}.
    @JavascriptInterface
    public String request(String method, String path, String body) {
        return store.handle(method, path, body == null ? "" : body, activity);
    }

    @JavascriptInterface
    public String getSetup() throws JSONException {
        JSONObject o = new JSONObject();
        o.put("ip", activity.savedIp());
        o.put("paired", activity.paired());
        o.put("typed", activity.typedIp);
        o.put("error", activity.setupError);
        return o.toString();
    }

    @JavascriptInterface
    public void pair(String ip, String code) {
        activity.runOnUiThread(() -> activity.pair(ip, code));
    }

    @JavascriptInterface
    public String getSafetyCode() {
        return activity.pendingSafetyCode();
    }

    @JavascriptInterface
    public void confirmPair() {
        activity.runOnUiThread(activity::confirmPair);
    }

    @JavascriptInterface
    public void reconnect() {
        activity.runOnUiThread(() -> activity.connectMac(activity.savedMacUrl(), activity.savedMacKey()));
    }

    @JavascriptInterface
    public void usePhone() {
        activity.runOnUiThread(activity::usePhone);
    }

    // Health sync state for the first screen.
    @JavascriptInterface
    public String getHealth() throws JSONException {
        JSONObject o = new JSONObject();
        o.put("supported", HealthUploader.supported());
        o.put("on", HealthUploader.enabled(activity));
        o.put("status", HealthUploader.status(activity));
        o.put("granted", HealthUploader.grantedCount(activity));
        return o.toString();
    }

    @JavascriptInterface
    public void startHealth() {
        activity.runOnUiThread(activity::startHealth);
    }

    @JavascriptInterface
    public void openHealthSettings() {
        activity.runOnUiThread(activity::openHealthSettings);
    }

    @JavascriptInterface
    public void stopHealth() {
        activity.runOnUiThread(activity::stopHealth);
    }

    @JavascriptInterface
    public String readClipboard() {
        ClipboardManager manager = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
        ClipData clip = manager.getPrimaryClip();
        if (clip == null || clip.getItemCount() == 0) return "";
        CharSequence text = clip.getItemAt(0).coerceToText(activity);
        return text == null ? "" : text.toString();
    }
}
