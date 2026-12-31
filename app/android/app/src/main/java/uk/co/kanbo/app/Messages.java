package uk.co.kanbo.app;

import androidx.annotation.NonNull;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

/** What Google brings, also while Kanbo is closed. Kanbo's server sends the words only as data: the notice, with its buttons, is ours to draw. */
public class Messages extends FirebaseMessagingService {

    @Override
    public void onMessageReceived(@NonNull RemoteMessage message) {
        Notices.show(this, message.getData());
    }

    /** The page asks for this phone's address each time Kanbo is opened (src/lib/phoneNotices.ts), and tells the server. */
    @Override
    public void onNewToken(@NonNull String address) {}
}
