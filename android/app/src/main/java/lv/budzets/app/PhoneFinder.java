package lv.budzets.app;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.os.SystemClock;
import android.os.VibrationEffect;
import android.os.Vibrator;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Find my phone, plus the app's own update check. Both work while the app is closed.
 *
 * Start reaches the phone by push (Firebase high priority), which Android delivers right away even after hours
 * of lying still. As a backup, every ~30 s while the phone is awake an alarm asks the Worker (one small GET).
 * Ringing uses the alarm sound at full volume, so it is heard with the phone on silent too; Do Not Disturb
 * is turned off while it rings (the payment listener is allowed to do that) and everything is put back after.
 * Stop: the button in the notification, opening the app, or Stop on the page.
 */
final class PhoneFinder {
    static final String PREFS = "finder";
    static final String ACTION_POLL = "lv.budzets.app.FIND_POLL";
    static final String ACTION_STOP = "lv.budzets.app.FIND_STOP";
    private static final long POLL_MS = 30_000L;
    private static final long UPDATE_EVERY_MS = 6 * 60 * 60 * 1000L;
    private static final long MAX_RING_MS = 10 * 60 * 1000L;
    private static final String CH_FIND = "find";
    private static final String CH_UPDATE = "update";
    private static final int NOTE_FIND = 7101;
    private static final int NOTE_UPDATE = 7102;

    private static MediaPlayer player;
    private static PowerManager.WakeLock ringLock;
    private static int savedAlarmVolume = -1;
    private static int savedFilter = -1;
    private static long ringStarted;

    private PhoneFinder() {}

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** Set from the web app: where the Worker is and the owner password to ask it with. */
    static void configure(Context c, String url, String token) {
        prefs(c).edit().putString("url", url == null ? "" : url.trim()).putString("token", token == null ? "" : token).apply();
        schedule(c, 2_000L);
        registerPush(c);
    }

    static boolean configured(Context c) {
        SharedPreferences p = prefs(c);
        return !p.getString("url", "").isEmpty() && !p.getString("token", "").isEmpty();
    }

    /** Next check in delayMs (inexact while the phone sleeps; Android decides the exact moment). */
    static void schedule(Context c, long delayMs) {
        try {
            AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            Intent i = new Intent(c, FinderReceiver.class).setAction(ACTION_POLL);
            PendingIntent pi = PendingIntent.getBroadcast(c, 1, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            long at = SystemClock.elapsedRealtime() + delayMs;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pi);
            else am.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pi);
        } catch (Exception ignored) {
        }
    }

    /** One check: the find state, and now and then the app update. Runs off the main thread. */
    static void pollNow(Context c) {
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        PowerManager.WakeLock wl = pm == null ? null : pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "cbudget:find-poll");
        try {
            if (wl != null) wl.acquire(20_000L);
            if (configured(c)) {
                SharedPreferences p = prefs(c);
                JSONObject r = http("GET", p.getString("url", "") + "/find/poll", p.getString("token", ""), null);
                if (r != null) {
                    boolean ring = r.optBoolean("ring", false);
                    String id = r.optString("id", "");
                    if (ring && !isRinging() && !id.equals(p.getString("stoppedId", ""))) start(c, id);
                    else if (!ring && isRinging()) stop(c, false);
                }
            }
            if (isRinging() && SystemClock.elapsedRealtime() - ringStarted > MAX_RING_MS) stop(c, true);
            checkUpdate(c);
            if (System.currentTimeMillis() - prefs(c).getLong("fcmAt", 0) > 24 * 60 * 60 * 1000L) registerPush(c);
        } catch (Exception ignored) {
        } finally {
            if (wl != null && wl.isHeld()) wl.release();
            schedule(c, isRinging() ? 10_000L : POLL_MS);
        }
    }

    static synchronized boolean isRinging() {
        return player != null;
    }

    /**
     * Start ringing. Goes through RingService (a foreground service) so Android keeps it going with the app
     * closed; if Android won't start one right now, rings directly.
     */
    static void start(Context c, String id) {
        if (isRinging()) return;
        Context app = c.getApplicationContext();
        try {
            Intent i = new Intent(app, RingService.class).putExtra("id", id == null ? "" : id);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) app.startForegroundService(i); else app.startService(i);
        } catch (Exception e) {
            startRinging(app, id, true);
        }
    }

    static synchronized void startRinging(Context c, String id, boolean postNote) {
        if (player != null) return;
        Context app = c.getApplicationContext();
        prefs(c).edit().putString("ringId", id).apply();
        try {
            AudioManager am = (AudioManager) app.getSystemService(Context.AUDIO_SERVICE);
            if (am != null) {
                savedAlarmVolume = am.getStreamVolume(AudioManager.STREAM_ALARM);
                am.setStreamVolume(AudioManager.STREAM_ALARM, am.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0);
            }
            savedFilter = PaymentListener.allowAllSounds();
            Uri tone = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (tone == null) tone = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            MediaPlayer mp = new MediaPlayer();
            mp.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
            mp.setDataSource(app, tone);
            mp.setLooping(true);
            mp.setWakeMode(app, PowerManager.PARTIAL_WAKE_LOCK);
            mp.prepare();
            mp.start();
            player = mp;
            ringStarted = SystemClock.elapsedRealtime();
            PowerManager pm = (PowerManager) app.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                ringLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "cbudget:find-ring");
                ringLock.acquire(MAX_RING_MS + 60_000L);
            }
            vibrate(app, true);
            if (postNote) showRingNote(app);
            final String rid = id;
            new Thread(() -> report(app, "/find/ack", rid)).start();
        } catch (Exception e) {
            stop(c, false);
        }
    }

    /** Stops ringing and puts the volume and Do Not Disturb back. tellServer: stopped on the phone. */
    static synchronized void stop(Context c, boolean tellServer) {
        Context app = c.getApplicationContext();
        if (player != null) {
            try { player.stop(); } catch (Exception ignored) {}
            try { player.release(); } catch (Exception ignored) {}
            player = null;
        }
        if (ringLock != null && ringLock.isHeld()) ringLock.release();
        ringLock = null;
        vibrate(app, false);
        try {
            AudioManager am = (AudioManager) app.getSystemService(Context.AUDIO_SERVICE);
            if (am != null && savedAlarmVolume >= 0) am.setStreamVolume(AudioManager.STREAM_ALARM, savedAlarmVolume, 0);
        } catch (Exception ignored) {
        }
        savedAlarmVolume = -1;
        if (savedFilter >= 0) PaymentListener.restoreFilter(savedFilter);
        savedFilter = -1;
        NotificationManager nm = (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(NOTE_FIND);
        try { app.stopService(new Intent(app, RingService.class)); } catch (Exception ignored) {}
        String id = prefs(app).getString("ringId", "");
        prefs(app).edit().putString("stoppedId", id).apply(); // never ring again for the same Start
        if (tellServer) new Thread(() -> report(app, "/find/stopped", id)).start();
    }

    private static void vibrate(Context c, boolean on) {
        try {
            Vibrator v = (Vibrator) c.getSystemService(Context.VIBRATOR_SERVICE);
            if (v == null) return;
            if (!on) { v.cancel(); return; }
            long[] pattern = {0, 800, 600};
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) v.vibrate(VibrationEffect.createWaveform(pattern, 0));
            else v.vibrate(pattern, 0);
        } catch (Exception ignored) {
        }
    }

    private static void channels(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel f = new NotificationChannel(CH_FIND, "Find my phone", NotificationManager.IMPORTANCE_HIGH);
        f.setSound(null, null);
        nm.createNotificationChannel(f);
        nm.createNotificationChannel(new NotificationChannel(CH_UPDATE, "App updates", NotificationManager.IMPORTANCE_DEFAULT));
    }

    static final int NOTE_ID = NOTE_FIND;

    private static void showRingNote(Context c) {
        try {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            android.app.Notification n = ringNote(c);
            if (nm != null && n != null) nm.notify(NOTE_FIND, n);
        } catch (Exception ignored) {
        }
    }

    static android.app.Notification ringNote(Context c) {
        try {
            channels(c);
            PendingIntent stop = PendingIntent.getBroadcast(c, 2, new Intent(c, FinderReceiver.class).setAction(ACTION_STOP),
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            PendingIntent open = PendingIntent.getActivity(c, 3, new Intent(c, MainActivity.class).putExtra("stopRing", true),
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            android.app.Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? new android.app.Notification.Builder(c, CH_FIND) : new android.app.Notification.Builder(c);
            b.setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
                    .setContentTitle("Find my phone")
                    .setContentText("Ringing so you can find it. Tap Stop.")
                    .setOngoing(true)
                    .setCategory(android.app.Notification.CATEGORY_ALARM)
                    .setContentIntent(open)
                    .setDeleteIntent(stop)
                    .setFullScreenIntent(open, true)
                    .addAction(android.R.drawable.ic_media_pause, "Stop", stop);
            return b.build();
        } catch (Exception e) {
            return null;
        }
    }

    // ---- push (Firebase): wakes the phone right away, even after hours lying still ----
    /** Sends this phone's push address to the Worker (when Firebase is set up in the APK). */
    static void registerPush(Context c) {
        if (!configured(c)) return;
        try {
            com.google.firebase.messaging.FirebaseMessaging.getInstance().getToken()
                    .addOnSuccessListener(t -> new Thread(() -> sendPushToken(c.getApplicationContext(), t)).start());
        } catch (Throwable ignored) {
            // no google-services.json in this build: polling only
        }
    }

    static void sendPushToken(Context c, String token) {
        if (token == null || token.isEmpty() || !configured(c)) return;
        SharedPreferences p = prefs(c);
        try {
            JSONObject body = new JSONObject();
            body.put("fcm", token);
            if (http("POST", p.getString("url", "") + "/find/register", p.getString("token", ""), body.toString()) != null)
                p.edit().putString("fcmSent", token).putLong("fcmAt", System.currentTimeMillis()).apply();
        } catch (Exception ignored) {
        }
    }

    // ---- app updates (a new APK on GitHub) ----
    // The web app publishes android-version.json next to itself; when its versionCode is newer than this
    // APK, a notification offers the download. Checked every 6 hours, also while the app is closed.
    private static void checkUpdate(Context c) {
        SharedPreferences p = prefs(c);
        long now = System.currentTimeMillis();
        if (now - p.getLong("updChecked", 0) < UPDATE_EVERY_MS) return;
        p.edit().putLong("updChecked", now).apply();
        JSONObject v = http("GET", BuildConfig.APP_URL + "android-version.json?t=" + now, null, null);
        if (v == null) return;
        int code = v.optInt("versionCode", 0);
        String url = v.optString("url", "");
        if (code <= BuildConfig.VERSION_CODE || !url.startsWith("https://")) return;
        if (p.getInt("updNotified", 0) == code) return;
        p.edit().putInt("updNotified", code).apply();
        try {
            channels(c);
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            PendingIntent get = PendingIntent.getActivity(c, 4, new Intent(Intent.ACTION_VIEW, Uri.parse(url)),
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            android.app.Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? new android.app.Notification.Builder(c, CH_UPDATE) : new android.app.Notification.Builder(c);
            b.setSmallIcon(android.R.drawable.stat_sys_download)
                    .setContentTitle("CBudget update")
                    .setContentText(v.optString("notes", "Tap to download the new app version"))
                    .setAutoCancel(true)
                    .setContentIntent(get);
            nm.notify(NOTE_UPDATE, b.build());
        } catch (Exception ignored) {
        }
    }

    private static void report(Context c, String path, String id) {
        SharedPreferences p = prefs(c);
        if (!configured(c)) return;
        try {
            JSONObject body = new JSONObject();
            body.put("id", id);
            http("POST", p.getString("url", "") + path, p.getString("token", ""), body.toString());
        } catch (Exception ignored) {
        }
    }

    private static JSONObject http(String method, String url, String token, String body) {
        HttpURLConnection con = null;
        try {
            con = (HttpURLConnection) new URL(url).openConnection();
            con.setRequestMethod(method);
            con.setConnectTimeout(10_000);
            con.setReadTimeout(10_000);
            con.setUseCaches(false);
            if (token != null && !token.isEmpty()) con.setRequestProperty("Authorization", "Bearer " + token);
            if (body != null) {
                con.setDoOutput(true);
                con.setRequestProperty("content-type", "application/json");
                try (OutputStream os = con.getOutputStream()) { os.write(body.getBytes(StandardCharsets.UTF_8)); }
            }
            if (con.getResponseCode() != 200) return null;
            try (InputStream in = con.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[4096];
                int n;
                while ((n = in.read(buf)) > 0 && out.size() < 65536) out.write(buf, 0, n);
                return new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
            }
        } catch (Exception e) {
            return null;
        } finally {
            if (con != null) con.disconnect();
        }
    }
}
