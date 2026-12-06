package lv.budzets.app;

import android.app.Notification;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/** Keeps find-my-phone ringing with the app closed (a foreground service with the Stop notification). */
public class RingService extends Service {
    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification n = PhoneFinder.ringNote(this);
        try {
            if (n != null) {
                if (Build.VERSION.SDK_INT >= 29) startForeground(PhoneFinder.NOTE_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                else startForeground(PhoneFinder.NOTE_ID, n);
            }
        } catch (Exception ignored) {
        }
        String id = intent == null ? "" : intent.getStringExtra("id");
        PhoneFinder.startRinging(this, id, n == null);
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
