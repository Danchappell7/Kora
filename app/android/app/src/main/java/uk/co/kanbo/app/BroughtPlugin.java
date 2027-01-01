package uk.co.kanbo.app;

import android.content.Context;
import android.net.Uri;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The pictures and files that wait on this phone for their tasks (Brought.java), for Kanbo's page, which puts them there (src/lib/brought.ts).
 * The iPhone's is BroughtPlugin.swift.
 */
@CapacitorPlugin(name = "Brought")
public class BroughtPlugin extends Plugin {

    @Override
    public void load() {
        Brought.heardBy(this);
    }

    /** Something can go on its task now. */
    void ready() {
        notifyListeners("ready", new JSObject());
    }

    /** All of this person's. What Kanbo was never asked for (the phone closed it meanwhile) is sent on its way first. */
    @PluginMethod
    public void list(PluginCall call) {
        JSArray items = new JSArray();
        for (JSONObject it : Brought.waiting(getContext(), call.getString("user", ""))) {
            Brought.adopt(getContext(), it);
            if (Brought.count(it) == 0) continue; // (only words: there's nothing for the page to put anywhere)
            JSObject said = new JSObject();
            said.put("id", it.optString("id"));
            said.put("title", it.optString("title"));
            said.put("no", it.optBoolean("no"));
            said.put("sent", it.optInt("sent"));
            said.put("files", it.optJSONArray("files"));
            if (it.has("task")) said.put("task", it.optString("task"));
            items.put(said);
        }
        call.resolve(new JSObject().put("items", items));
    }

    /** A piece of one, as text: a large one in one go would be in memory several times over. */
    @PluginMethod
    public void piece(PluginCall call) {
        File file = Brought.file(getContext(), call.getString("item"), call.getString("file"));
        int at = Math.max(0, call.getInt("at", 0)), size = Math.max(1, Math.min(call.getInt("size", 1), 4 * 1024 * 1024));
        if (file == null || !file.isFile()) {
            call.reject("It isn't there");
            return;
        }
        try (RandomAccessFile from = new RandomAccessFile(file, "r")) {
            byte[] some = new byte[(int) Math.max(0, Math.min(size, from.length() - at))];
            from.seek(at);
            from.readFully(some);
            call.resolve(new JSObject().put("data", Base64.encodeToString(some, Base64.NO_WRAP)));
        } catch (IOException unread) {
            call.reject("It can't be read");
        }
    }

    /** Kanbo's server has it. */
    @PluginMethod
    public void done(PluginCall call) {
        Brought.done(getContext(), call.getString("item"), call.getString("file"));
        call.resolve();
    }

    private static File shown(Context context) {
        return new File(context.getCacheDir(), "brought");
    }

    /**
     * Their addresses for the phone's own Share sheet, under their own names. They're copies: an app that's given one may still be reading it
     * after the sheet has gone.
     */
    @PluginMethod
    public void out(PluginCall call) {
        JSONObject it = Brought.read(getContext(), call.getString("item"));
        JSONArray files = it == null ? null : it.optJSONArray("files");
        if (files == null) {
            call.reject("It isn't there");
            return;
        }
        Brought.remove(shown(getContext()));
        JSArray all = new JSArray();
        try {
            for (int i = 0; i < files.length(); i++) {
                JSONObject one = files.optJSONObject(i);
                File from = one == null ? null : Brought.file(getContext(), it.optString("id"), one.optString("id")), place = new File(shown(getContext()), String.valueOf(i + 1));
                if (from == null || !from.isFile()) continue;
                if (!place.mkdirs()) throw new IOException("No room");
                File to = new File(place, one.optString("name"));
                try (InputStream in = new FileInputStream(from); OutputStream out = new FileOutputStream(to)) {
                    Taking.pour(in, out, Brought.BIGGEST);
                }
                all.put(Uri.fromFile(to).toString());
            }
            call.resolve(new JSObject().put("files", all));
        } catch (IOException full) {
            call.reject("They can't be copied");
        }
    }

    /** The person has them somewhere else now, or doesn't want them. */
    @PluginMethod
    public void drop(PluginCall call) {
        Brought.drop(getContext(), call.getString("item"));
        call.resolve();
    }

    /** Somebody signs out, and has said that what waits may go: these, which they were told of. */
    @PluginMethod
    public void forget(PluginCall call) {
        for (JSONObject it : Brought.waiting(getContext(), call.getString("user", ""))) if (Brought.count(it) > 0) Brought.drop(getContext(), it.optString("id"));
        Brought.remove(shown(getContext()));
        call.resolve();
    }
}
