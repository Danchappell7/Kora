package uk.co.kanbo.app;

import android.content.Context;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * "When" and "Where" in the window for a new task (Capture).
 *
 * Where: the projects that the person who's signed in may add tasks to, as Kanbo last said (the function `device`, GET /places). Kept here
 * (places.json: { user, all: [{ id, name, team? }] }), so that the window has them without a connection; gone with the sign-out, and never shown
 * to somebody else.
 *
 * And what's to be said about a task that waited for a connection and didn't go where it was to (told.json), until Kanbo's page has said it
 * (src/lib/places.ts). The iPhone's are Places.swift and PlacesPlugin.swift.
 */
final class Places {

    /** "When", in days from today; NEVER: no date. A week from today is what Kanbo's own quick dates mean by "Next week" (presetDate, in src/data/data.ts). */
    static final int NEVER = -1;
    static final int[] DAYS = { NEVER, 0, 1, 7 };
    static final int[] CALLED = { R.string.when_none, R.string.when_today, R.string.when_tomorrow, R.string.when_week };
    private static final int MOST = 200;
    /** Kanbo's page, while there is one. */
    private static WeakReference<PlacesPlugin> page = new WeakReference<>(null);

    private Places() {}

    static void heardBy(PlacesPlugin plugin) {
        page = new WeakReference<>(plugin);
    }

    /** The day as this phone has it now: a window that's still open after midnight means the new day. In days, not in hours: one has 23 or 25 when the clocks change. */
    static String day(int away) {
        return LocalDate.now().plusDays(away).toString();
    }

    private static AtomicFile file(Context context, String name) {
        return new AtomicFile(new File(context.getFilesDir(), name));
    }

    private static JSONObject read(Context context, String name) {
        try {
            return new JSONObject(new String(file(context, name).readFully(), StandardCharsets.UTF_8));
        } catch (IOException | JSONException none) {
            return new JSONObject();
        }
    }

    private static void write(Context context, String name, JSONObject what) {
        AtomicFile file = file(context, name);
        FileOutputStream out = null;
        try {
            out = file.startWrite();
            out.write(what.toString().getBytes(StandardCharsets.UTF_8));
            file.finishWrite(out);
        } catch (IOException full) {
            if (out != null) file.failWrite(out);
        }
    }

    /** None: Kanbo hasn't said, or there are none. The window doesn't ask where, then. */
    static synchronized JSONArray kept(Context context, String user) {
        JSONObject here = read(context, "places.json");
        JSONArray all = here.optJSONArray("all");
        return all == null || user == null || !user.equals(here.optString("user")) ? new JSONArray() : all;
    }

    /** Instead of what was here. Not when that person has signed out since Kanbo was asked: what comes too late isn't written down. */
    private static synchronized void keep(Context context, JSONObject me, JSONArray all) {
        JSONObject now = Notices.me(context);
        if (now == null || !now.optString("key").equals(me.optString("key"))) return;
        try {
            write(context, "places.json", new JSONObject().put("user", me.optString("user")).put("all", all));
        } catch (JSONException never) {
            // a name and a list: that's always JSON
        }
    }

    /** Somebody else is signed in now, or nobody (""): what was theirs before goes, whether Kanbo can be asked or not. */
    static synchronized void only(Context context, String user) {
        if (!user.equals(read(context, "places.json").optString("user"))) file(context, "places.json").delete();
    }

    /** Asks Kanbo, with this phone's own key. `first`: the workspace they're in, or "personal". Never on the thread that draws. */
    static boolean renew(Context context, String user, String first) {
        JSONObject me = Notices.me(context);
        // (signed out, or another person by now: what was known isn't theirs)
        if (me == null || !me.optString("user").equals(user)) {
            only(context, me == null ? "" : me.optString("user"));
            return false;
        }
        only(context, user);
        Press.Answer answer = Press.ask(me, "/places?first=" + first.replaceAll("[^0-9a-zA-Z-]", ""), null, null, 12_000);
        // nobody there: what was known stays
        if (answer.status == 0 || answer.status == 429 || answer.status >= 500) return true;
        // (a key that has ended: nothing to choose from, and nothing else of theirs is shown)
        if (answer.status == 401) {
            Press.shut(context, me);
            return false;
        }
        JSONArray all = new JSONArray();
        // (a function that doesn't know the question yet: nothing to choose from either)
        boolean said = answer.status >= 200 && answer.status < 300;
        try {
            JSONArray found = said ? new JSONObject(answer.words).optJSONArray("projects") : null;
            for (int i = 0; found != null && i < found.length() && all.length() < MOST; i++) {
                JSONObject one = found.optJSONObject(i);
                if (one == null || !one.optString("id").matches("[0-9a-fA-F-]{36}") || one.optString("name").isEmpty()) continue;
                all.put(new JSONObject().put("id", one.optString("id")).put("name", one.optString("name")).put("team", one.optString("team")));
            }
        } catch (JSONException unread) {
            return true;
        }
        keep(context, me, all);
        return said;
    }

    /** What Kanbo answered to a wish that was kept (Press.Send), if there's anything in it to say. */
    static void heard(Context context, String user, String title, String answer) {
        synchronized (Places.class) {
            try {
                JSONObject said = new JSONObject(answer);
                if (said.optString("instead").isEmpty()) return;
                JSONArray all = read(context, "told.json").optJSONArray("all");
                if (all == null) all = new JSONArray();
                all.put(new JSONObject().put("user", user).put("words", said.optString("instead")).put("title", Notices.or(said.optString("title"), title)).put("task", said.optString("id")));
                write(context, "told.json", new JSONObject().put("all", all));
            } catch (JSONException unread) {
                return;
            }
        }
        PlacesPlugin open = page.get();
        if (open != null) open.said();
    }

    /** This person's, each told once. */
    static synchronized JSONArray take(Context context, String user) {
        JSONArray all = read(context, "told.json").optJSONArray("all"), mine = new JSONArray(), others = new JSONArray();
        for (int i = 0; all != null && i < all.length(); i++) {
            JSONObject one = all.optJSONObject(i);
            if (one != null) (one.optString("user").equals(user) ? mine : others).put(one);
        }
        if (mine.length() == 0) return mine;
        try {
            if (others.length() == 0) file(context, "told.json").delete();
            else write(context, "told.json", new JSONObject().put("all", others));
        } catch (JSONException never) {
            // a list: that's always JSON
        }
        return mine;
    }

    /** Signed out: nothing here is for the next person. */
    static synchronized void forget(Context context) {
        file(context, "places.json").delete();
        file(context, "told.json").delete();
    }
}
