package uk.co.kanbo.app;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ImageDecoder;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.util.Size;
import android.webkit.MimeTypeMap;
import androidx.annotation.RequiresApi;
import androidx.core.content.IntentCompat;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The pictures and files among what was shared (Capture). Each is copied into Kanbo's own folder as it comes (Brought.java), a picture made
 * smaller first: the permission to read them ends with the window. The iPhone's is Taking.swift.
 */
final class Taking {

    private static final int LONGEST = 2048;
    /** What's there now, as Brought keeps it, and a small look at each picture (none for a file). */
    final JSONArray files = new JSONArray();
    final List<Bitmap> looks = new ArrayList<>();
    /** What isn't, in words. */
    final List<String> no = new ArrayList<>();
    /** What the first file is called: that's what the task is about. A picture's name says nothing. */
    String name = "";
    private int pictures = 0;

    private Taking() {}

    /** The addresses in what another app sent. */
    static List<Uri> in(Intent from) {
        List<Uri> all = new ArrayList<>();
        try {
            if (Intent.ACTION_SEND_MULTIPLE.equals(from.getAction())) {
                List<Uri> some = IntentCompat.getParcelableArrayListExtra(from, Intent.EXTRA_STREAM, Uri.class);
                if (some != null) for (Uri one : some) if (one != null) all.add(one);
            } else {
                Uri one = IntentCompat.getParcelableExtra(from, Intent.EXTRA_STREAM, Uri.class);
                if (one != null) all.add(one);
            }
        } catch (RuntimeException unread) {
            // another app can send anything: what isn't an address isn't one
        }
        return all;
    }

    /** Never on the thread that draws. One after the other, so only one picture is ever in memory. */
    static Taking take(Context context, List<Uri> came, String id) {
        Taking taken = new Taking();
        File folder = Brought.folder(context, id);
        boolean room = folder != null && (folder.isDirectory() || folder.mkdirs());
        int noPictures = 0, noFiles = 0;
        for (Uri one : came.subList(0, Math.min(came.size(), Brought.MOST))) {
            String type = type(context.getContentResolver(), one);
            boolean picture = type.startsWith("image/");
            try {
                if (!room) throw new IOException("No room");
                if (!"content".equals(one.getScheme()) || !open(context, one)) throw new IOException("Not something that's shared");
                taken.add(context, folder, one, type, picture);
            } catch (IOException | RuntimeException | OutOfMemoryError cant) {
                if (picture) noPictures++;
                else noFiles++;
            }
        }
        if (noPictures > 0) taken.no.add(noPictures == 1 ? context.getString(R.string.capture_no_picture) : context.getString(R.string.capture_no_pictures, noPictures));
        if (noFiles > 0) taken.no.add(noFiles == 1 ? context.getString(R.string.capture_no_file) : context.getString(R.string.capture_no_files, noFiles));
        if (came.size() > Brought.MOST) taken.no.add(context.getString(R.string.capture_first, Brought.MOST));
        return taken;
    }

    /** From another app, or from Kanbo's own Share sheet (saveFile, in src/lib/native.ts). Nobody gets Kanbo to send anything else of its own. */
    private static boolean open(Context context, Uri one) {
        if (!(context.getPackageName() + ".fileprovider").equals(one.getAuthority())) return true;
        List<String> path = one.getPathSegments();
        return path.size() > 2 && "my_cache_images".equals(path.get(0)) && ("brought".equals(path.get(1)) || "out".equals(path.get(1))) && !path.contains("..");
    }

    /** When they're there. Empty: there are none. */
    String later(Context context) {
        int all = files.length();
        if (all == 0) return "";
        if (pictures == all) return context.getString(all == 1 ? R.string.capture_picture_later : R.string.capture_pictures_later);
        return context.getString(all == 1 ? R.string.capture_file_later : R.string.capture_files_later);
    }

    private void add(Context context, File folder, Uri one, String type, boolean picture) throws IOException {
        ContentResolver from = context.getContentResolver();
        String id = UUID.randomUUID().toString(), called = "";
        long size = -1;
        try (Cursor about = from.query(one, new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE }, null, null, null)) {
            if (about != null && about.moveToFirst()) {
                int name = about.getColumnIndex(OpenableColumns.DISPLAY_NAME), much = about.getColumnIndex(OpenableColumns.SIZE);
                if (name >= 0 && !about.isNull(name)) called = about.getString(name);
                if (much >= 0 && !about.isNull(much)) size = about.getLong(much);
            }
        } catch (RuntimeException unnamed) {
            // (an app needn't say: it gets a name of ours)
        }
        File to = new File(folder, id);
        Bitmap look = null;
        try {
            if (picture) {
                Bitmap small = smaller(from, one);
                try (OutputStream out = new FileOutputStream(to)) {
                    // (made from the picture alone: where and with what it was taken stays behind)
                    if (!small.compress(Bitmap.CompressFormat.JPEG, 80, out)) throw new IOException("Not written");
                } finally {
                    small.recycle();
                }
                BitmapFactory.Options few = new BitmapFactory.Options();
                few.inSampleSize = 8;
                look = BitmapFactory.decodeFile(to.getPath(), few);
                if (look == null) throw new IOException("Not a picture");
                called = clean(called.replaceFirst("\\.[A-Za-z0-9]{1,5}$", ""), context.getString(R.string.capture_picture, files.length() + 1)) + ".jpg";
                type = "image/jpeg";
            } else {
                called = clean(called, context.getString(R.string.capture_file, files.length() + 1));
                boolean all = size <= Brought.BIGGEST;
                if (all) {
                    try (InputStream in = from.openInputStream(one); OutputStream out = new FileOutputStream(to)) {
                        if (in == null) throw new IOException("Nothing there");
                        all = pour(in, out, Brought.BIGGEST);
                    }
                }
                if (!all) {
                    long most = Brought.BIGGEST / 1_048_576;
                    no.add(size > Brought.BIGGEST ? context.getString(R.string.capture_big, called, (size + 1_048_575) / 1_048_576, most) : context.getString(R.string.capture_too_big, called, most));
                    Brought.remove(to);
                    return;
                }
                if (to.length() == 0) throw new IOException("Empty");
                if (name.isEmpty()) name = called;
            }
            files.put(new JSONObject().put("id", id).put("name", called).put("mime", type).put("size", to.length()));
            looks.add(look);
            if (picture) pictures++;
        } catch (JSONException never) {
            throw new IOException(never);
        } catch (IOException | RuntimeException | OutOfMemoryError cant) {
            Brought.remove(to);
            throw cant;
        }
    }

    /** True: that was all of it. False: there's more than `most`. */
    static boolean pour(InputStream in, OutputStream out, long most) throws IOException {
        byte[] some = new byte[64 * 1024];
        long all = 0;
        for (int n; (n = in.read(some)) > 0; ) {
            all += n;
            if (all > most) return false;
            out.write(some, 0, n);
        }
        return true;
    }

    private static String type(ContentResolver from, Uri one) {
        String type = null;
        try {
            type = from.getType(one);
        } catch (RuntimeException unsaid) {
            // then by its name
        }
        if (type == null) {
            String path = Notices.or(one.getLastPathSegment(), "");
            type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(path.substring(path.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT));
        }
        return type == null ? "application/octet-stream" : type;
    }

    /** A name that can be a file's everywhere. */
    private static String clean(String name, String other) {
        String one = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]+", " ").replaceAll("^[. ]+|[. ]+$", "");
        if (one.isEmpty()) return other;
        if (one.length() <= 120) return one;
        int end = one.lastIndexOf('.');
        return end > 0 && one.length() - end <= 11 ? one.substring(0, 120 - (one.length() - end)) + one.substring(end) : one.substring(0, 120);
    }

    /* ---------------- a picture, as Kanbo keeps it: at most 2,048 across, upright, never in memory whole ---------------- */

    private static Bitmap smaller(ContentResolver from, Uri one) throws IOException {
        Bitmap small = Build.VERSION.SDK_INT >= 28 ? decoded(from, one) : sampled(from, one);
        if (!small.hasAlpha()) return small;
        // a JPEG can't be seen through: what was clear is white, as on the page it came from
        Bitmap paper = Bitmap.createBitmap(small.getWidth(), small.getHeight(), Bitmap.Config.ARGB_8888);
        Canvas on = new Canvas(paper);
        on.drawColor(Color.WHITE);
        on.drawBitmap(small, 0, 0, null);
        small.recycle();
        return paper;
    }

    /** (this one turns it upright by itself) */
    @RequiresApi(28)
    private static Bitmap decoded(ContentResolver from, Uri one) throws IOException {
        return ImageDecoder.decodeBitmap(ImageDecoder.createSource(from, one), (decoder, about, source) -> {
            Size size = about.getSize();
            float much = (float) LONGEST / Math.max(size.getWidth(), size.getHeight());
            if (much < 1) decoder.setTargetSize(Math.max(1, Math.round(size.getWidth() * much)), Math.max(1, Math.round(size.getHeight() * much)));
            decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
        });
    }

    /** Before Android 9. */
    private static Bitmap sampled(ContentResolver from, Uri one) throws IOException {
        BitmapFactory.Options how = new BitmapFactory.Options();
        how.inJustDecodeBounds = true;
        try (InputStream in = from.openInputStream(one)) {
            BitmapFactory.decodeStream(in, null, how);
        }
        int longest = Math.max(how.outWidth, how.outHeight), turned = ExifInterface.ORIENTATION_NORMAL;
        if (longest <= 0) throw new IOException("Not a picture");
        how.inJustDecodeBounds = false;
        how.inSampleSize = Math.max(1, Integer.highestOneBit(longest / LONGEST));
        try (InputStream in = from.openInputStream(one)) {
            if (in != null) turned = new ExifInterface(in).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
        } catch (IOException unsaid) {
            // it says nothing about that: then it's upright
        }
        Bitmap all;
        try (InputStream in = from.openInputStream(one)) {
            all = BitmapFactory.decodeStream(in, null, how);
        }
        if (all == null) throw new IOException("Not a picture");
        float much = Math.min(1f, (float) LONGEST / Math.max(all.getWidth(), all.getHeight()));
        Matrix way = new Matrix();
        way.postScale(much, much);
        // 2, 4, 5 and 7 are mirrored as well: what front cameras make
        if (turned == ExifInterface.ORIENTATION_FLIP_HORIZONTAL || turned == ExifInterface.ORIENTATION_TRANSPOSE || turned == ExifInterface.ORIENTATION_TRANSVERSE) way.postScale(-1, 1);
        if (turned == ExifInterface.ORIENTATION_FLIP_VERTICAL) way.postScale(1, -1);
        if (turned == ExifInterface.ORIENTATION_ROTATE_180) way.postRotate(180);
        if (turned == ExifInterface.ORIENTATION_ROTATE_90 || turned == ExifInterface.ORIENTATION_TRANSVERSE) way.postRotate(90);
        if (turned == ExifInterface.ORIENTATION_ROTATE_270 || turned == ExifInterface.ORIENTATION_TRANSPOSE) way.postRotate(270);
        Bitmap small = Bitmap.createBitmap(all, 0, 0, all.getWidth(), all.getHeight(), way, true);
        if (small != all) all.recycle();
        return small;
    }
}
