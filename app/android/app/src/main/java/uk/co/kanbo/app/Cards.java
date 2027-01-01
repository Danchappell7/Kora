package uk.co.kanbo.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.provider.ContactsContract;
import android.provider.ContactsContract.Intents.Insert;
import android.provider.Settings;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.PickVisualMediaRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.common.MlKitException;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.documentscanner.GmsDocumentScannerOptions;
import com.google.mlkit.vision.documentscanner.GmsDocumentScanning;
import com.google.mlkit.vision.documentscanner.GmsDocumentScanningResult;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;
import java.io.File;
import java.io.IOException;
import java.util.List;
import java.util.function.Consumer;

/**
 * A business card, read on this phone, and the phone's own form for a new contact. Google's scanner takes and straightens the picture, and its
 * reader gives the lines, with their places: both run here, and the picture is deleted as soon as it's read. Which line is the name is for the
 * page to say (src/lib/cardText.ts). The page's side is src/lib/cards.ts, the iPhone's is Cards.swift.
 */
@CapacitorPlugin(name = "KanboCards")
public class Cards extends Plugin {

    /** Why there are no words. The page's side has the same two (src/lib/cards.ts). */
    private static final String NOT_READABLE = "not_readable", NOT_READY = "not_ready";

    /** On a test phone, in place of the scanner (src/debug, TryCard.java). */
    static Consumer<Cards> instead;

    private ActivityResultLauncher<IntentSenderRequest> scanner;
    private ActivityResultLauncher<PickVisualMediaRequest> photos;
    /** The scanner is open for this one. */
    private PluginCall waiting;
    /** A card has been asked for since Kanbo was started. */
    private boolean asked;
    /** The picture that's being read, until its answer has gone; and after that, when there was nobody to give it to. In memory only. */
    private Reading latest;

    /** One picture, and the request it answers: a second card may be asked for while the first is still being read. */
    private static final class Reading {

        PluginCall call;
        JSObject found;

        Reading(PluginCall call) {
            this.call = call;
        }
    }

    @Override
    public void load() {
        scanner = getActivity().registerForActivityResult(new ActivityResultContracts.StartIntentSenderForResult(), (back) -> {
            GmsDocumentScanningResult seen = back.getResultCode() == Activity.RESULT_OK && back.getData() != null ? GmsDocumentScanningResult.fromActivityResultIntent(back.getData()) : null;
            List<GmsDocumentScanningResult.Page> pages = seen == null ? null : seen.getPages();
            if (pages == null || pages.isEmpty()) answer(new JSObject());
            else read(pages.get(0).getImageUri());
        });
        photos = getActivity().registerForActivityResult(new ActivityResultContracts.PickVisualMedia(), (picture) -> {
            if (picture == null) answer(new JSObject());
            else read(picture);
        });
    }

    /**
     * Answers { lines: [{ text, x, y, w, h }], width, height }, from the top left, or {} when the person closed it. "not_readable": there was
     * nothing to read. "not_ready": Google hasn't brought this phone its reader yet, which it does by itself once Kanbo is installed.
     * (Google's scanner asks for the camera itself, so Kanbo needs no permission for it.)
     */
    @PluginMethod
    public void scan(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (waiting != null) waiting.resolve(new JSObject());
            waiting = call;
            asked = true;
            // (one that was kept for a page that never came for it is older than this)
            if (latest != null && latest.call == null) latest = null;
            if (instead != null) {
                instead.accept(this);
                return;
            }
            GmsDocumentScannerOptions how = new GmsDocumentScannerOptions.Builder()
                .setGalleryImportAllowed(true)
                .setPageLimit(1)
                .setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_JPEG)
                .setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_BASE)
                .build();
            try {
                GmsDocumentScanning.getClient(how)
                    .getStartScanIntent(getActivity())
                    .addOnSuccessListener((opens) -> scanner.launch(new IntentSenderRequest.Builder(opens).build()))
                    .addOnFailureListener((none) -> pick());
            } catch (RuntimeException none) {
                pick();
            }
        });
    }

    /**
     * Android may shut Kanbo behind the scanner, and start it again for the picture: then nobody is waiting for it. Is there such a card, read or
     * nearly? { there: true }. With `take` it's handed over, now or as soon as it's read, in the same form as scan's. (The page asks as it opens.)
     */
    @PluginMethod
    public void left(PluginCall call) {
        boolean take = Boolean.TRUE.equals(call.getBoolean("take", false));
        getActivity().runOnUiThread(() -> {
            if (latest == null && waiting == null) call.resolve(new JSObject());
            else if (!take) call.resolve(new JSObject().put("there", true));
            else if (latest == null) waiting = call;
            else if (latest.found == null) latest.call = call;
            else {
                JSObject found = latest.found;
                latest = null;
                call.resolve(found);
            }
        });
    }

    /** Signed out. */
    @PluginMethod
    public void forget(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            latest = null;
            call.resolve();
        });
    }

    /** A phone without Google's services, or too small for its scanner: a picture of the card from their photos. */
    private void pick() {
        try {
            photos.launch(new PickVisualMediaRequest.Builder().setMediaType(ActivityResultContracts.PickVisualMedia.ImageOnly.INSTANCE).build());
        } catch (RuntimeException none) {
            fail();
        }
    }

    /** The picture is taken. Whoever asked for it gets what's in it, whatever is asked for next; and the page can say that it's being read. */
    void read(Uri picture) {
        Reading one = new Reading(waiting);
        waiting = null;
        try {
            // (nobody asked, in a Kanbo that has been running all along: it's the other of two scanners, and its request has been answered)
            if (one.call == null && asked) return;
            latest = one;
            notifyListeners("reading", new JSObject());
            InputImage image = InputImage.fromFilePath(getContext(), picture);
            read(TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS), image, 20, one);
        } catch (IOException | RuntimeException unreadable) {
            done(one, null, NOT_READABLE);
        } finally {
            // (the scanner leaves its picture among Kanbo's own files; one from their photos is theirs)
            if ("file".equals(picture.getScheme()) && picture.getPath() != null) new File(picture.getPath()).delete();
        }
    }

    private void read(TextRecognizer reader, InputImage image, int tries, Reading one) {
        reader
            .process(image)
            .addOnSuccessListener((found) -> {
                reader.close();
                JSArray lines = new JSArray();
                for (Text.TextBlock block : found.getTextBlocks()) for (Text.Line line : block.getLines()) {
                    Rect at = line.getBoundingBox();
                    if (at != null) lines.put(new JSObject().put("text", line.getText()).put("x", at.left).put("y", at.top).put("w", at.width()).put("h", at.height()));
                }
                boolean turned = image.getRotationDegrees() % 180 != 0;
                if (lines.length() == 0) done(one, null, NOT_READABLE);
                else done(one, new JSObject().put("lines", lines).put("width", turned ? image.getHeight() : image.getWidth()).put("height", turned ? image.getWidth() : image.getHeight()), null);
            })
            .addOnFailureListener((why) -> {
                // the first card on a phone that has never read one: Google is still bringing the reader, which takes some seconds
                boolean coming = why instanceof MlKitException && ((MlKitException) why).getErrorCode() == MlKitException.UNAVAILABLE;
                if (coming && tries > 0) new Handler(Looper.getMainLooper()).postDelayed(() -> read(reader, image, tries - 1, one), 1500);
                else {
                    reader.close();
                    done(one, null, coming ? NOT_READY : NOT_READABLE);
                }
            });
    }

    /** What's in it. Null: nothing that could be read, and `why`. */
    private void done(Reading one, JSObject found, String why) {
        PluginCall call = one.call;
        if (call == null) {
            // (no lines means "couldn't be read", which the page has to hear when it comes, and why)
            one.found = found != null ? found : new JSObject().put("lines", new JSArray()).put("why", why);
            return;
        }
        if (latest == one) latest = null;
        if (found != null) call.resolve(found);
        else call.reject(why);
    }

    void answer(JSObject found) {
        PluginCall call = waiting;
        waiting = null;
        if (call != null) call.resolve(found);
    }

    private void fail() {
        PluginCall call = waiting;
        waiting = null;
        if (call != null) call.reject(NOT_READABLE);
    }

    /** The phone's settings, at Kanbo's page. */
    @PluginMethod
    public void settings(PluginCall call) {
        getActivity().startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null)));
        call.resolve();
    }

    /** The phone's own form for a new contact, filled in. They save it, or don't; Kanbo isn't told, and never sees their contacts. */
    @PluginMethod
    public void contact(PluginCall call) {
        JSArray phones = call.getArray("phones", new JSArray()), emails = call.getArray("emails", new JSArray());
        Intent form = new Intent(Insert.ACTION)
            .setType(ContactsContract.RawContacts.CONTENT_TYPE)
            .putExtra(Insert.NAME, call.getString("name", ""))
            .putExtra(Insert.COMPANY, call.getString("company", ""))
            .putExtra(Insert.JOB_TITLE, call.getString("job", ""));
        String[] phoneAt = { Insert.PHONE, Insert.SECONDARY_PHONE, Insert.TERTIARY_PHONE }, emailAt = { Insert.EMAIL, Insert.SECONDARY_EMAIL, Insert.TERTIARY_EMAIL };
        for (int i = 0; i < 3; i++) {
            if (i < phones.length()) form.putExtra(phoneAt[i], phones.optString(i));
            if (i < emails.length()) form.putExtra(emailAt[i], emails.optString(i));
        }
        try {
            getActivity().startActivity(form);
            call.resolve();
        } catch (ActivityNotFoundException none) {
            call.reject("There's no app for contacts");
        }
    }
}
