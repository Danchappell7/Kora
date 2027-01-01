package uk.co.kanbo.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import org.json.JSONException;

/**
 * A card lies in front of a test phone's camera, which nobody can hold there: a picture of one ("card.png") that's read as the scanner's would
 * be, or what the phone would have read ("card.json") where Google brings a test phone no reader. Not in the app people get.
 */
public class TryCard extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent said) {
        String name = said.getStringExtra("file");
        File card = name == null ? null : new File(context.getCacheDir(), name);
        Cards.instead = card == null ? null : (cards) -> {
            if (!name.endsWith(".json")) {
                cards.read(Uri.fromFile(card));
                return;
            }
            try {
                cards.answer(new JSObject(new String(Files.readAllBytes(card.toPath()))));
            } catch (IOException | JSONException never) {
                cards.answer(new JSObject());
            }
        };
    }
}
