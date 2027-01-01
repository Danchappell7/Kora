package uk.co.kanbo.app;

import android.content.Context;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The pictures and files of a task that was shared into Kanbo from another app (Capture). They wait here, each in the folder of its task's own
 * number, until Kanbo is open and its page puts them on the task (src/lib/brought.ts). A task of nothing but words is here as well, until Kanbo
 * has it; and one that Kanbo wouldn't have, until the person has seen that and deletes it; so is a reply to a notice. Signing out leaves them: they're that person's, and go on once they're signed in here again. The iPhone's is Brought.swift.
 *
 * What's written beside them (about.json): id, user, title and body as Kanbo was asked; made, when; files: [{ id, name, mime, size }]; sent, how
 * many are on the task by now. And once Kanbo has answered: task, the task's own id, or no, when it won't have it, and why. handed: since when
 * the phone itself is to ask, as soon as there's a connection (Press.Send); 0, it isn't. reply: it was one, to the notice called title.
 */
final class Brought {

    static final int MOST = 5;
    /** What Kanbo itself takes (onPickFiles, in TaskDetail.tsx). */
    static final long BIGGEST = 25L * 1024 * 1024;
    /** Kanbo's page, while there is one. */
    private static WeakReference<BroughtPlugin> page = new WeakReference<>(null);

    private Brought() {}

    static void heardBy(BroughtPlugin plugin) {
        page = new WeakReference<>(plugin);
    }

    private static File all(Context context) {
        return new File(context.getFilesDir(), "brought");
    }

    /** (named by ids only: whatever is asked, nothing outside is reached) */
    static File folder(Context context, String id) {
        return id != null && id.matches("[0-9a-fA-F-]{36}") ? new File(all(context), id) : null;
    }

    /** Its folder is there. */
    static boolean begin(Context context, String id) {
        File folder = folder(context, id);
        return folder != null && (folder.isDirectory() || folder.mkdirs());
    }

    static File file(Context context, String id, String one) {
        File folder = folder(context, id);
        return folder != null && one != null && one.matches("[0-9a-fA-F-]{36}") ? new File(folder, one) : null;
    }

    static synchronized JSONObject read(Context context, String id) {
        File folder = folder(context, id);
        if (folder == null || !folder.isDirectory()) return null;
        try {
            return new JSONObject(new String(new AtomicFile(new File(folder, "about.json")).readFully(), StandardCharsets.UTF_8));
        } catch (IOException | JSONException none) {
            return null;
        }
    }

    /** From here on they're Kanbo's to look after. False: it couldn't be written down. */
    static synchronized boolean keep(Context context, JSONObject about) {
        File folder = folder(context, about.optString("id"));
        if (folder == null || !folder.isDirectory()) return false;
        AtomicFile file = new AtomicFile(new File(folder, "about.json"));
        FileOutputStream out = null;
        try {
            out = file.startWrite();
            out.write(about.toString().getBytes(StandardCharsets.UTF_8));
            file.finishWrite(out);
            return true;
        } catch (IOException full) {
            if (out != null) file.failWrite(out);
            return false;
        }
    }

    /** The window is still open and can try again: until then they're nobody's. */
    static synchronized void unkeep(Context context, String id) {
        File folder = folder(context, id);
        if (folder != null) new AtomicFile(new File(folder, "about.json")).delete();
    }

    /** How many pictures and files it has (left). */
    static int count(JSONObject it) {
        JSONArray files = it.optJSONArray("files");
        return files == null ? 0 : files.length();
    }

    /** What this person's waits here, the oldest first. Nobody else's is ever told of. */
    static synchronized List<JSONObject> waiting(Context context, String user) {
        List<JSONObject> here = new ArrayList<>();
        File[] folders = all(context).listFiles();
        if (folders == null || user == null || user.isEmpty()) return here;
        for (File one : folders) {
            JSONObject it = read(context, one.getName());
            if (it != null) {
                if (user.equals(it.optString("user"))) here.add(it);
            } else if (!new File(one, "about.json").exists() && one.lastModified() < System.currentTimeMillis() - 86_400_000L) remove(one); // a window that was put away before its Add left them
        }
        here.sort((a, b) -> Long.compare(a.optLong("made"), b.optLong("made")));
        return here;
    }

    /** Kanbo has the task, under this id of its own; or (none) it won't have it, and says why. Never for an answer that leaves that open: Press.isNo. */
    static void answered(Context context, String id, String task, String why) {
        synchronized (Brought.class) {
            JSONObject it = read(context, id);
            if (it == null || it.has("task")) return;
            // (it's in, and there's nothing to put on it: that was all. What Kanbo won't have stays, with its words)
            if (task != null && count(it) == 0) drop(context, id);
            else {
                try {
                    if (task == null) it.put("no", true).put("why", why);
                    else it.put("task", task);
                } catch (JSONException never) {
                    return;
                }
                keep(context, it);
            }
        }
        BroughtPlugin open = page.get();
        if (open != null) open.ready();
    }

    /** A reply to a notice that wasn't sent, and won't be: its words stay until the person has seen that. False: there was no room to keep it. */
    static boolean refused(Context context, String id, String user, String title, String words, String why) {
        synchronized (Brought.class) {
            try {
                JSONObject it = new JSONObject();
                it.put("id", id).put("user", user).put("title", title).put("body", new JSONObject().put("body", words).toString());
                it.put("made", System.currentTimeMillis()).put("files", new JSONArray()).put("sent", 0).put("no", true).put("why", why).put("reply", true);
                if (!begin(context, id)) return false;
                if (!keep(context, it)) {
                    drop(context, id);
                    return false;
                }
            } catch (JSONException never) {
                return false;
            }
        }
        BroughtPlugin open = page.get();
        if (open != null) open.ready();
        return true;
    }

    /** The phone asks Kanbo for the task by itself from now on, or (somebody signed out) no longer. */
    static synchronized void hand(Context context, String id, boolean handed) {
        JSONObject it = read(context, id); // (as it is now: the answer may have come in the meantime)
        try {
            if (it != null) keep(context, it.put("handed", handed ? System.currentTimeMillis() : 0L));
        } catch (JSONException never) {
            // a name and a number: that's always JSON
        }
    }

    static synchronized void unhandAll(Context context) {
        File[] folders = all(context).listFiles();
        if (folders == null) return;
        for (File one : folders) {
            JSONObject it = read(context, one.getName());
            if (it != null && it.optLong("handed") > 0) hand(context, one.getName(), false);
        }
    }

    /**
     * A task whose answer never came: Kanbo was closed meanwhile, its wish went with a sign-out, or this phone's key was no good any more. Asked
     * again under the same number it's added once. (A minute later: the window may still be waiting for its answer. And a day after it was handed
     * over: the phone may have closed Kanbo before that was written down, and then nobody is asking)
     */
    static synchronized void adopt(Context context, JSONObject it) {
        long now = System.currentTimeMillis();
        if (it.has("task") || it.optBoolean("no") || Math.abs(now - it.optLong("handed")) < 86_400_000L || it.optLong("made") > now - 60_000) return;
        if (Press.open(context, it.optString("user"))) Press.sendTask(context, it.optString("id"), it.optString("user"));
    }

    /** One is on the task: it goes from the phone, and the folder with the last. */
    static synchronized void done(Context context, String id, String one) {
        JSONObject it = read(context, id);
        JSONArray files = it == null ? null : it.optJSONArray("files");
        File gone = file(context, id, one);
        if (files == null || gone == null) return;
        JSONArray left = new JSONArray();
        for (int i = 0; i < files.length(); i++) {
            JSONObject file = files.optJSONObject(i);
            if (file != null && !one.equals(file.optString("id"))) left.put(file);
        }
        if (left.length() == files.length()) return;
        if (left.length() == 0) {
            drop(context, id);
            return;
        }
        try {
            it.put("files", left).put("sent", it.optInt("sent") + 1);
        } catch (JSONException never) {
            return;
        }
        if (keep(context, it)) remove(gone);
    }

    /** Somebody signs out and lets the pictures go. What they wrote isn't in Kanbo yet, and stays theirs: it goes on once they're signed in here again. */
    static synchronized void letGo(Context context, String id) {
        JSONObject it = read(context, id);
        if (it == null) return;
        if (it.has("task")) {
            drop(context, id);
            return;
        }
        JSONArray files = it.optJSONArray("files");
        try {
            it.put("files", new JSONArray());
        } catch (JSONException never) {
            return;
        }
        boolean kept = keep(context, it);
        for (int i = 0; files != null && i < files.length(); i++) {
            JSONObject one = files.optJSONObject(i);
            File gone = one == null ? null : file(context, id, one.optString("id"));
            if (gone != null) remove(gone);
        }
        if (!kept) keep(context, it); // (there's room now)
    }

    static synchronized void drop(Context context, String id) {
        File gone = folder(context, id);
        if (gone != null) remove(gone);
    }

    static void remove(File what) {
        File[] inside = what.listFiles();
        if (inside != null) for (File one : inside) remove(one);
        // (one that can't be removed now is tried again the next time)
        what.delete();
    }
}
