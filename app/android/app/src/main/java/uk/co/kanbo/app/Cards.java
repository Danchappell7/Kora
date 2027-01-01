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

    /** On a test phone, in place of the scanner (src/debug, TryCard.java). */
    static Consumer<Cards> instead;

    private ActivityResultLauncher<IntentSenderRequest> scanner;
    private ActivityResultLauncher<PickVisualMediaRequest> photos;
    private PluginCall waiting;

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
     * nothing to read, or nothing on this phone that could. (Google's scanner asks for the camera itself, so Kanbo needs no permission for it.)
     */
    @PluginMethod
    public void scan(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (waiting != null) waiting.resolve(new JSObject());
            waiting = call;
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

    /** A phone without Google's services, or too small for its scanner: a picture of the card from their photos. */
    private void pick() {
        try {
            photos.launch(new PickVisualMediaRequest.Builder().setMediaType(ActivityResultContracts.PickVisualMedia.ImageOnly.INSTANCE).build());
        } catch (RuntimeException none) {
            fail();
        }
    }

    void read(Uri picture) {
        try {
            InputImage image = InputImage.fromFilePath(getContext(), picture);
            read(TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS), image, 20);
        } catch (IOException | RuntimeException unreadable) {
            fail();
        } finally {
            // (the scanner leaves its picture among Kanbo's own files; one from their photos is theirs)
            if ("file".equals(picture.getScheme()) && picture.getPath() != null) new File(picture.getPath()).delete();
        }
    }

    private void read(TextRecognizer reader, InputImage image, int tries) {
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
                if (lines.length() == 0) fail();
                else answer(new JSObject().put("lines", lines).put("width", turned ? image.getHeight() : image.getWidth()).put("height", turned ? image.getWidth() : image.getHeight()));
            })
            .addOnFailureListener((why) -> {
                // the first card on a phone that has never read one: Google is still bringing the reader, which takes some seconds
                boolean coming = why instanceof MlKitException && ((MlKitException) why).getErrorCode() == MlKitException.UNAVAILABLE;
                if (coming && tries > 0) new Handler(Looper.getMainLooper()).postDelayed(() -> read(reader, image, tries - 1), 1500);
                else {
                    reader.close();
                    fail();
                }
            });
    }

    void answer(JSObject found) {
        PluginCall call = waiting;
        waiting = null;
        if (call != null) call.resolve(found);
    }

    private void fail() {
        PluginCall call = waiting;
        waiting = null;
        if (call != null) call.reject("not_readable");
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
