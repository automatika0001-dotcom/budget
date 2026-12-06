package lv.budzets.app;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

/** Find my phone by push: Start / Stop from the find page arrive here even with the app closed. */
public class FindPushService extends FirebaseMessagingService {
    @Override
    public void onMessageReceived(RemoteMessage m) {
        String type = m.getData().get("type");
        String id = m.getData().get("id");
        if ("ring".equals(type)) {
            if (id != null && id.equals(PhoneFinder.prefs(this).getString("stoppedId", ""))) return; // already stopped
            PhoneFinder.start(this, id);
        } else if ("stop".equals(type)) {
            PhoneFinder.stop(this, false);
        }
    }

    @Override
    public void onNewToken(String token) {
        new Thread(() -> PhoneFinder.sendPushToken(getApplicationContext(), token)).start();
    }
}
