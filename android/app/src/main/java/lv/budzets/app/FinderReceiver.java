package lv.budzets.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Wakes up for the find-my-phone check (alarm), the Stop button, and after the phone restarts or the app updates. */
public class FinderReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String a = intent == null || intent.getAction() == null ? "" : intent.getAction();
        final Context c = context.getApplicationContext();
        if (PhoneFinder.ACTION_STOP.equals(a)) {
            PhoneFinder.stop(c, true);
            return;
        }
        // poll, boot, app updated: check now (network off the main thread)
        final PendingResult done = goAsync();
        new Thread(() -> {
            try {
                PhoneFinder.pollNow(c);
            } finally {
                done.finish();
            }
        }).start();
    }
}
