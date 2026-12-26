package com.eason.nowshare;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;

import org.json.JSONException;
import org.json.JSONObject;

// Phone-only control state. It mirrors the Mac server's /api routes, so the same panel works unchanged.
// Sharing does not survive an app restart, like the Mac version.
final class LocalStore {
    static final String PIIK_SITE = "https://demo.piik.tv";
    private static final String PREFS = "now-share-local";
    private static final int MAX_STATUS = 140;
    private static final String[] SIGNAL_KEYS = {"app", "tab", "tabUrl", "game", "link"};

    // key, label, color: the same list as ACTIVITIES in the Mac server.
    private static final String[][] ACTIVITIES = {
        {"working", "工作中", "#3478e5"},
        {"browsing", "上網中", "#2b9bb3"},
        {"chatting", "聊天中", "#3f9f6b"},
        {"coding", "寫程式", "#6b5ce7"},
        {"meeting", "開會中", "#5b6b7a"},
        {"studying", "學習中", "#3a8f8a"},
        {"gaming", "打遊戲", "#e0833a"},
        {"watching", "看影片", "#d64541"},
        {"music", "聽音樂", "#e05297"},
        {"drawing", "畫畫", "#2fa66a"},
        {"eating", "吃飯", "#c9833a"},
        {"break", "休息一下", "#d98e04"},
        {"sleeping", "睡覺中", "#4b4f7a"},
        {"away", "暫時離開", "#8ea3b8"},
    };

    static final class HttpError extends RuntimeException {
        final int status;

        HttpError(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    private final SharedPreferences prefs;
    private String status;
    private String activity;
    private String inviteUrl;
    private String watchUrl;
    private String nowLink;
    private boolean app;
    private boolean tab;
    private boolean tabUrl;
    private boolean game;
    private boolean link;
    private boolean sharing = false;
    private long updatedAt;

    LocalStore(Context context) {
        prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        status = prefs.getString("status", "");
        activity = prefs.getString("activity", "working");
        if (!isActivity(activity)) activity = "working";
        inviteUrl = prefs.getString("inviteUrl", "");
        watchUrl = prefs.getString("watchUrl", "");
        nowLink = prefs.getString("nowLink", "");
        app = prefs.getBoolean("app", true);
        tab = prefs.getBoolean("tab", true);
        tabUrl = prefs.getBoolean("tabUrl", false);
        game = prefs.getBoolean("game", true);
        link = prefs.getBoolean("link", true);
        updatedAt = prefs.getLong("updatedAt", System.currentTimeMillis());
    }

    synchronized String watchUrl() {
        return watchUrl;
    }

    // Entry point for the bridge. Returns {"status": N, "body": "<json>"}.
    synchronized String handle(String method, String path, String body, Activity activity) {
        String p = path == null ? "/" : path;
        int q = p.indexOf('?');
        if (q >= 0) p = p.substring(0, q);
        try {
            JSONObject out;
            if (method.equals("GET") && p.equals("/api/state")) {
                out = publicState();
            } else if (method.equals("GET") && p.equals("/api/host")) {
                out = hostState();
            } else if (method.equals("POST") && p.equals("/api/state")) {
                out = postState(parse(body));
            } else if (method.equals("POST") && p.equals("/api/share")) {
                out = postShare(parse(body), activity);
            } else if (method.equals("POST") && p.equals("/api/invite")) {
                out = postInvite(parse(body));
            } else if (method.equals("POST") && p.equals("/api/watch-url")) {
                out = postWatchUrl(parse(body));
            } else if (method.equals("POST") && p.equals("/api/now-link")) {
                out = postNowLink(parse(body));
            } else if (method.equals("POST") && p.equals("/api/signals")) {
                out = postSignals(parse(body));
            } else {
                return reply(404, error("not found"));
            }
            return reply(200, out);
        } catch (HttpError e) {
            return reply(e.status, error(e.getMessage()));
        } catch (JSONException e) {
            return reply(400, error("請求格式錯誤"));
        }
    }

    private JSONObject publicState() throws JSONException {
        String[] a = activityOf(activity);
        JSONObject o = new JSONObject();
        o.put("status", status);
        o.put("activity", activity);
        o.put("activityLabel", a[1]);
        o.put("activityColor", a[2]);
        o.put("presence", JSONObject.NULL);
        o.put("sharing", sharing);
        JSONObject signals = new JSONObject();
        if (link && !nowLink.isEmpty()) signals.put("link", nowLink);
        o.put("signals", signals);
        o.put("watchable", !watchUrl.isEmpty() && sharing);
        o.put("updatedAt", updatedAt);
        return o;
    }

    private JSONObject hostState() throws JSONException {
        JSONObject o = publicState();
        o.put("inviteUrl", inviteUrl);
        o.put("watchUrl", watchUrl);
        o.put("nowLink", nowLink);
        JSONObject acts = new JSONObject();
        for (String[] a : ACTIVITIES) {
            JSONObject x = new JSONObject();
            x.put("label", a[1]);
            x.put("color", a[2]);
            acts.put(a[0], x);
        }
        o.put("activities", acts);
        JSONObject cfg = new JSONObject();
        cfg.put("app", app);
        cfg.put("tab", tab);
        cfg.put("tabUrl", tabUrl);
        cfg.put("game", game);
        cfg.put("link", link);
        o.put("signalSettings", cfg);
        o.put("signalPreview", new JSONObject());
        JSONObject ts = new JSONObject();
        ts.put("dnsName", "這支手機");
        ts.put("ip", JSONObject.NULL);
        ts.put("online", true);
        o.put("tailscale", ts);
        o.put("piikAppFound", true);
        return o;
    }

    private JSONObject postState(JSONObject b) throws JSONException {
        if (b.has("status")) {
            Object v = b.get("status");
            if (!(v instanceof String)) throw new HttpError(400, "狀態格式錯誤");
            status = cleanText((String) v);
        }
        if (b.has("activity")) {
            Object v = b.get("activity");
            if (!(v instanceof String) || !isActivity((String) v)) throw new HttpError(400, "不認識的類型");
            activity = (String) v;
        }
        touch();
        return publicState();
    }

    private JSONObject postShare(JSONObject b, Activity context) throws JSONException {
        if (!b.has("on") || !(b.get("on") instanceof Boolean)) throw new HttpError(400, "缺少 on");
        boolean on = b.getBoolean("on");
        String typed = b.optString("inviteUrl", "").trim();
        if (!typed.isEmpty()) inviteUrl = checkedUrl(typed, "邀請連結格式不正確");
        sharing = on;
        if (on && context != null) {
            // Phone sharing runs on the official site: Camera or Browser capture there.
            context.runOnUiThread(() -> {
                try {
                    context.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(PIIK_SITE)));
                } catch (RuntimeException ignored) {
                    // No browser installed; the panel still shows the share state.
                }
            });
        }
        touch();
        return hostState();
    }

    private JSONObject postInvite(JSONObject b) throws JSONException {
        inviteUrl = checkedUrl(b.optString("inviteUrl", "").trim(), "邀請連結格式不正確");
        touch();
        return hostState();
    }

    private JSONObject postWatchUrl(JSONObject b) throws JSONException {
        if (!b.has("url") || !(b.get("url") instanceof String)) throw new HttpError(400, "缺少 url");
        watchUrl = checkedUrl(b.getString("url").trim(), "網址格式不正確");
        touch();
        return hostState();
    }

    private JSONObject postNowLink(JSONObject b) throws JSONException {
        if (!b.has("url") || !(b.get("url") instanceof String)) throw new HttpError(400, "缺少 url");
        nowLink = checkedUrl(b.getString("url").trim(), "連結格式不正確");
        touch();
        return hostState();
    }

    private JSONObject postSignals(JSONObject b) throws JSONException {
        for (String key : SIGNAL_KEYS) {
            if (!b.has(key)) continue;
            Object v = b.get(key);
            if (!(v instanceof Boolean)) throw new HttpError(400, "設定格式錯誤");
            boolean on = (Boolean) v;
            switch (key) {
                case "app": app = on; break;
                case "tab": tab = on; break;
                case "tabUrl": tabUrl = on; break;
                case "game": game = on; break;
                case "link": link = on; break;
                default: break;
            }
        }
        touch();
        return hostState();
    }

    private void touch() {
        updatedAt = System.currentTimeMillis();
        prefs.edit()
            .putString("status", status)
            .putString("activity", activity)
            .putString("inviteUrl", inviteUrl)
            .putString("watchUrl", watchUrl)
            .putString("nowLink", nowLink)
            .putBoolean("app", app)
            .putBoolean("tab", tab)
            .putBoolean("tabUrl", tabUrl)
            .putBoolean("game", game)
            .putBoolean("link", link)
            .putLong("updatedAt", updatedAt)
            .apply();
    }

    private static String[] activityOf(String key) {
        for (String[] a : ACTIVITIES) {
            if (a[0].equals(key)) return a;
        }
        return ACTIVITIES[0];
    }

    private static boolean isActivity(String key) {
        for (String[] a : ACTIVITIES) {
            if (a[0].equals(key)) return true;
        }
        return false;
    }

    private static String checkedUrl(String value, String message) {
        if (value.isEmpty()) return "";
        if (!value.matches("https?://\\S{1,500}")) throw new HttpError(400, message);
        return value;
    }

    private static String cleanText(String raw) {
        String t = raw.replaceAll("[\\u0000-\\u001f\\u007f]", " ").trim();
        if (t.codePointCount(0, t.length()) <= MAX_STATUS) return t;
        return t.substring(0, t.offsetByCodePoints(0, MAX_STATUS));
    }

    private static JSONObject parse(String body) throws JSONException {
        if (body == null || body.trim().isEmpty()) return new JSONObject();
        return new JSONObject(body);
    }

    private static String reply(int status, JSONObject body) {
        JSONObject r = new JSONObject();
        try {
            r.put("status", status);
            r.put("body", body.toString());
        } catch (JSONException ignored) {
            // Keys are fixed strings, so this cannot fail.
        }
        return r.toString();
    }

    private static JSONObject error(String message) {
        JSONObject o = new JSONObject();
        try {
            o.put("error", message);
        } catch (JSONException ignored) {
            // Fixed key, cannot fail.
        }
        return o;
    }
}
