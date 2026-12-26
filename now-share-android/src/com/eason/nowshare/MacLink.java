package com.eason.nowshare;

import android.net.http.SslCertificate;
import android.os.Build;
import android.os.Bundle;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.Certificate;
import java.security.cert.CertificateException;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLException;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

// Talks to the Mac's device listener by IP address over TLS. The Mac has its own certificate: the phone
// remembers its fingerprint when pairing and accepts nothing else afterwards. Call from a background thread.
final class MacLink {
    static final int PORT = 7790;
    private static final int TIMEOUT_MS = 8000;

    static final class Failure extends Exception {
        Failure(String message) {
            super(message);
        }
    }

    static String baseFor(String ip) {
        return "https://" + ip + ":" + PORT;
    }

    static String fingerprint(Certificate certificate) throws GeneralSecurityException {
        StringBuilder out = new StringBuilder();
        for (byte b : MessageDigest.getInstance("SHA-256").digest(certificate.getEncoded())) {
            out.append(String.format("%02X", b & 0xff));
        }
        return out.toString();
    }

    // The same short form the Mac panel shows.
    static String safetyCode(String pin) {
        return pin.substring(0, 24).replaceAll("(.{4})(?=.)", "$1 ");
    }

    // For the WebView, which reports the certificate in its own class.
    static boolean matches(SslCertificate shown, String pin) {
        try {
            Bundle state = SslCertificate.saveState(shown);
            byte[] der = state == null ? null : state.getByteArray("x509-certificate");
            if (der == null || pin.isEmpty()) return false;
            return pin.equals(fingerprint(CertificateFactory.getInstance("X.509")
                .generateCertificate(new ByteArrayInputStream(der))));
        } catch (GeneralSecurityException e) {
            return false;
        }
    }

    // Accepts exactly the pinned certificate. With no pin yet it accepts any, and is used only to
    // read the certificate for the owner to compare; nothing secret goes over such a connection.
    private static final class Pinned implements X509TrustManager {
        private final String pin;

        Pinned(String pin) {
            this.pin = pin;
        }

        @Override
        public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            if (pin == null) return;
            try {
                if (chain.length == 0 || !pin.equals(fingerprint(chain[0]))) throw new CertificateException("certificate changed");
            } catch (GeneralSecurityException e) {
                throw new CertificateException(e);
            }
        }

        @Override
        public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            throw new CertificateException("not a server");
        }

        @Override
        public X509Certificate[] getAcceptedIssuers() {
            return new X509Certificate[0];
        }
    }

    static HttpURLConnection open(String url, String pin) throws IOException {
        // No proxy: the Mac is on the local network.
        HttpsURLConnection c = (HttpsURLConnection) new URL(url).openConnection(Proxy.NO_PROXY);
        try {
            SSLContext context = SSLContext.getInstance("TLS");
            context.init(null, new TrustManager[] {new Pinned(pin)}, null);
            c.setSSLSocketFactory(context.getSocketFactory());
        } catch (GeneralSecurityException e) {
            throw new IOException(e);
        }
        // The certificate itself is the identity; it carries no IP address to compare.
        c.setHostnameVerifier((host, session) -> true);
        c.setConnectTimeout(TIMEOUT_MS);
        c.setReadTimeout(TIMEOUT_MS);
        c.setInstanceFollowRedirects(false);
        return c;
    }

    private static Failure unreachable(IOException e) {
        if (e instanceof SSLException) return new Failure("安全碼不符或加密連線失敗。請在 Mac 上換一組配對碼重新配對。");
        return new Failure(e instanceof SocketTimeoutException
            ? "連線逾時。請確認手機和 Mac 在同一個 Wi-Fi、IP 正確、Mac 開著分享控制台。"
            : "連不到 Mac。請確認 IP 正確、Mac 開著分享控制台。");
    }

    // Reads the Mac's certificate fingerprint, to be confirmed by the owner before pairing.
    static String readPin(String ip) throws Failure {
        try {
            HttpsURLConnection c = (HttpsURLConnection) open(baseFor(ip) + "/api/state", null);
            try {
                c.connect();
                return fingerprint(c.getServerCertificates()[0]);
            } finally {
                c.disconnect();
            }
        } catch (IOException e) {
            throw unreachable(e);
        } catch (GeneralSecurityException e) {
            throw new Failure("讀不到 Mac 的憑證。");
        }
    }

    // Returns this phone's own key.
    static String pair(String ip, String code, String pin) throws Failure {
        try {
            HttpURLConnection c = open(baseFor(ip) + "/api/pair", pin);
            c.setRequestMethod("POST");
            c.setRequestProperty("content-type", "application/json");
            c.setDoOutput(true);
            JSONObject body = new JSONObject().put("code", code).put("name", Build.MODEL);
            try (OutputStream out = c.getOutputStream()) {
                out.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
            int status = c.getResponseCode();
            if (status == 403) throw new Failure("配對碼不對或已過期，請在 Mac 上換一組。");
            if (status != 200) throw new Failure("Mac 回應錯誤（" + status + "）。");
            try (InputStream in = c.getInputStream()) {
                return new JSONObject(new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8)).readLine())
                    .getString("key");
            }
        } catch (IOException e) {
            throw unreachable(e);
        } catch (JSONException e) {
            throw new Failure("Mac 的回應看不懂，兩邊版本要一致。");
        }
    }

    // The panel answers 302 to a good key. The key is only sent once the certificate matches.
    static void check(String base, String key, String pin) throws Failure {
        try {
            int status = open(base + "/host?key=" + key, pin).getResponseCode();
            if (status == 401) throw new Failure("配對已失效，請用新的配對碼再配對一次。");
            if (status != 302) throw new Failure("Mac 回應錯誤（" + status + "）。");
        } catch (IOException e) {
            throw unreachable(e);
        }
    }
}
