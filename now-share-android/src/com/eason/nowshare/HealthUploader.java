package com.eason.nowshare;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONObject;

import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

// Sends the latest Health Connect readings to the Mac's host panel, over the tailnet.
final class HealthUploader {
    private static final String PREFS = "now-share-app";
    private static final int JOB_ID = 1;
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor();

    static boolean supported() {
        return Build.VERSION.SDK_INT >= 34;
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean enabled(Context context) {
        return supported() && prefs(context).getBoolean("healthOn", false);
    }

    static String status(Context context) {
        return prefs(context).getString("healthStatus", "");
    }

    static int grantedCount(Context context) {
        if (!supported()) return 0;
        int count = 0;
        for (String name : HealthSync.PERMISSIONS) {
            if (context.checkSelfPermission(HealthSync.permission(name)) == PackageManager.PERMISSION_GRANTED) count++;
        }
        return count;
    }

    static boolean anyPermission(Context context) {
        return grantedCount(context) > 0;
    }

    // Access granted from the system settings screen also turns syncing on, unless the owner stopped it.
    static void enableIfGranted(Context context) {
        if (!enabled(context) && !prefs(context).getBoolean("healthStopped", false) && anyPermission(context)) {
            setEnabled(context, true);
        }
    }

    static void setStopped(Context context, boolean stopped) {
        prefs(context).edit().putBoolean("healthStopped", stopped).apply();
    }

    static void setStatus(Context context, String status) {
        prefs(context).edit().putString("healthStatus", status).apply();
    }

    static boolean backgroundAllowed(Context context) {
        return supported() && context.checkSelfPermission("android.permission.health.READ_HEALTH_DATA_IN_BACKGROUND")
            == PackageManager.PERMISSION_GRANTED;
    }

    // A force stop removes the job while the switch stays on: put it back.
    static void ensureScheduled(Context context) {
        if (enabled(context) && context.getSystemService(JobScheduler.class).getPendingJob(JOB_ID) == null) {
            schedule(context);
        }
    }

    private static void schedule(Context context) {
        // Runs about every 15 minutes, also after a restart.
        context.getSystemService(JobScheduler.class).schedule(
            new JobInfo.Builder(JOB_ID, new ComponentName(context, HealthJobService.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(15 * 60 * 1000L)
                .setPersisted(true)
                .build());
    }

    static void setEnabled(Context context, boolean on) {
        prefs(context).edit().putBoolean("healthOn", on).putString("healthStatus", on ? "同步中…" : "").apply();
        if (on) schedule(context);
        else context.getSystemService(JobScheduler.class).cancel(JOB_ID);
    }

    // Reads and uploads off the main thread; `done` (may be null) runs afterwards.
    static void sync(Context context, Runnable done) {
        sync(context, false, done);
    }

    // `background`: without the background-read permission nothing can be read, so leave the status alone.
    static void sync(Context context, boolean background, Runnable done) {
        Context app = context.getApplicationContext();
        WORKER.execute(() -> {
            try {
                if (enabled(app) && !(background && !backgroundAllowed(app))) {
                    String result = upload(app);
                    if (!backgroundAllowed(app)) result += "（只有 App 開著時會同步）";
                    prefs(app).edit().putString("healthStatus", result).apply();
                    report(app, result + "（授權 " + grantedCount(app) + " 項）");
                } else if (!background) {
                    report(app, supported()
                        ? "健康同步沒開（授權 " + grantedCount(app) + " 項）" + (status(app).isEmpty() ? "" : "，" + status(app))
                        : "這支手機的 Android 版本不支援");
                }
            } finally {
                if (done != null) done.run();
            }
        });
    }

    // Tells the paired Mac how the sync went. Failing to say so is not worth reporting anywhere.
    private static void report(Context context, String text) {
        String base = prefs(context).getString("macUrl", "");
        String key = prefs(context).getString("macKey", "");
        String pin = prefs(context).getString("macPin", "");
        if (!base.startsWith("https://") || key.isEmpty() || pin.isEmpty()) return;
        HttpURLConnection connection = null;
        try {
            connection = MacLink.open(base + "/api/health", pin);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("content-type", "application/json");
            connection.setRequestProperty("x-host-key", key);
            connection.setDoOutput(true);
            try (OutputStream body = connection.getOutputStream()) {
                body.write(new JSONObject().put("phoneStatus", text).toString().getBytes(StandardCharsets.UTF_8));
            }
            connection.getResponseCode();
        } catch (IOException | org.json.JSONException ignored) {
            // The next sync reports again.
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    // The Mac refuses readings older than a day (height and VO2 max change rarely and are kept).
    private static void dropStale(JSONObject readings) {
        long limit = System.currentTimeMillis() - 24 * 60 * 60 * 1000L;
        java.util.List<String> old = new java.util.ArrayList<>();
        for (java.util.Iterator<String> names = readings.keys(); names.hasNext();) {
            String name = names.next();
            JSONObject reading = readings.optJSONObject(name);
            if (!name.equals("heightCm") && !name.equals("vo2max") && reading != null && reading.optLong("at") <= limit) old.add(name);
        }
        for (String name : old) readings.remove(name);
    }

    private static int accepted(HttpURLConnection connection, int sent) {
        try (java.io.BufferedReader in = new java.io.BufferedReader(
                new java.io.InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8))) {
            org.json.JSONArray list = new JSONObject(in.readLine()).optJSONArray("accepted");
            return list == null ? sent : list.length();
        } catch (IOException | org.json.JSONException e) {
            return sent;
        }
    }

    private static String upload(Context context) {
        String base = prefs(context).getString("macUrl", "");
        String key = prefs(context).getString("macKey", "");
        String pin = prefs(context).getString("macPin", "");
        if (!base.startsWith("https://") || key.isEmpty() || pin.isEmpty()) return "要先和 Mac 配對";
        String time = new SimpleDateFormat("HH:mm", Locale.US).format(new Date());
        JSONObject readings = HealthSync.read(context);
        dropStale(readings);
        if (readings.length() == 0) {
            String why = HealthSync.lastError.isEmpty() ? "請確認 Mi Fitness 已連接 Health Connect 並同步過手環。" : HealthSync.lastError;
            return time + "　已授權 " + grantedCount(context) + " 項，但讀不到資料。" + why;
        }
        HttpURLConnection connection = null;
        try {
            connection = MacLink.open(base + "/api/health", pin);
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(15000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("content-type", "application/json");
            connection.setRequestProperty("x-host-key", key);
            connection.setDoOutput(true);
            try (OutputStream body = connection.getOutputStream()) {
                body.write(readings.toString().getBytes(StandardCharsets.UTF_8));
            }
            int code = connection.getResponseCode();
            if (code != 200) return time + "　Mac 回應 " + code;
            return time + "　已上傳 " + accepted(connection, readings.length()) + " 項";
        } catch (IOException e) {
            return time + "　連不到 Mac（在同一個 Wi-Fi 嗎？）";
        } finally {
            if (connection != null) connection.disconnect();
        }
    }
}
