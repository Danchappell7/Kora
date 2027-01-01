package uk.co.kanbo.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.os.Build;
import android.os.Bundle;
import androidx.annotation.NonNull;
import androidx.core.app.RemoteInput;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.OutOfQuotaPolicy;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * A button under a notice, pressed while Kanbo may be closed. The function `device` does what it asks for (supabase/functions/_shared/device.ts),
 * with this phone's own key. Without a connection the phone keeps it, and sends it by itself as soon as there is one.
 */
public class Press extends BroadcastReceiver {

    private static final String ALL = "kanbo-press", REPLY = "kanbo-reply", OF = "kanbo-of-";
    /**
     * The answers that are a no for good: Kanbo has read it, and won't have it. After any other one it's asked again later, and nothing is told or
     * thrown away: 409 on a task is "Still on it", when the first answer was lost on its way. Only Kanbo's own count, which say what's wrong under
     * "error": where it runs, 404 is also the answer while this part of Kanbo isn't in, or for a moment after it was renewed. The iPhone's are in
     * Device.swift.
     */
    private static final List<Integer> NO_FOR_GOOD = Arrays.asList(400, 403, 404, 405, 410, 413, 422);
    /** A key of this phone's that Kanbo doesn't know any more. What waits goes with the next one, when they've signed in again. */
    private static volatile String shut = "";

    @Override
    public void onReceive(Context context, Intent press) {
        Bundle said = press.getBundleExtra("said");
        String what = Notices.or(press.getStringExtra("what"), ""), task = said == null ? null : said.getString("task");
        if (task == null || !task.matches("[0-9a-fA-F-]{36}")) return;
        String tag = Notices.or(said.getString("tag"), "kanbo");
        // for whoever is signed in here, and nobody before them
        if (!Notices.isFor(context, said.getString("user"))) {
            Notices.clear(context, tag);
            return;
        }
        JSONObject body = new JSONObject();
        String way = what;
        try {
            if ("hour".equals(what)) {
                way = "again";
                // without a connection the phone does this one itself
                if (!connected(context)) {
                    again(context, said);
                    Notices.clear(context, tag);
                    return;
                }
            } else if ("move".equals(what)) body.put("date", LocalDate.now().plusDays(1).toString());
            else if ("reply".equals(what)) {
                Bundle typed = RemoteInput.getResultsFromIntent(press);
                CharSequence words = typed == null ? null : typed.getCharSequence("words");
                if (words == null || words.toString().trim().isEmpty()) return;
                body.put("body", words.toString().trim());
                if (said.getString("comment") != null) body.put("to", said.getString("comment"));
                // Android shows a reply as being sent until the notice is told something: that it's here
                Notices.say(context, Notices.or(said.getString("title"), "Kanbo"), context.getString(R.string.notices_sending), Notices.or(said.getString("url"), "/inbox"), tag, true);
            } else if (!"done".equals(what)) return;
        } catch (JSONException never) {
            return;
        }
        if (!send(context, "/task/" + task + "/" + way, body.toString(), UUID.randomUUID().toString(), said.getString("title"), said.getString("url"), said.getString("user"), tag)) {
            // (only words that are very long are too much for it: then they're told back)
            String why = "reply".equals(what) ? context.getString(R.string.notices_no_reply, body.optString("body")) : context.getString(R.string.notices_no);
            Notices.say(context, Notices.or(said.getString("title"), "Kanbo"), why, Notices.or(said.getString("url"), "/inbox"), tag, false);
            return;
        }
        if (!"reply".equals(what)) Notices.clear(context, tag);
    }

    static boolean isNo(Answer answer) {
        String error = in(answer.words, "error");
        // (on a tick, another task that comes first: that's a no as well)
        return !error.isEmpty() && (NO_FOR_GOOD.contains(answer.status) || (answer.status == 409 && "blocked".equals(error)));
    }

    /** Kanbo doesn't know this key. True: nor is there another by now (the page may have been given one a moment ago). */
    static boolean shut(Context context, JSONObject me) {
        JSONObject now = Notices.me(context);
        if (now != null && !now.optString("key").equals(me.optString("key"))) return false;
        shut = me.optString("key");
        Places.only(context, ""); // (signed out on another device: the names of their projects aren't shown here any more)
        return true;
    }

    /** Is there any use in asking for this person now? */
    static boolean open(Context context, String user) {
        JSONObject me = Notices.me(context);
        return me != null && user.equals(me.optString("user")) && !shut.equals(me.optString("key"));
    }

    /** A task that's kept here (Brought), with all that's to be said about it: the phone asks for it from now on. */
    static void sendTask(Context context, String id, String user) {
        // (written down first: it may be answered before the next line)
        Brought.hand(context, id, true);
        if (!send(context, "/task", null, id, null, "/today", user, "add:" + id)) Brought.hand(context, id, false);
    }

    /** Goes off as soon as there's a connection, and is kept by the phone until then. False: it's too long to keep (ten thousand letters). */
    static boolean send(Context context, String path, String body, String id, String title, String page, String user, String tag) {
        Data wish;
        try {
            wish = new Data.Builder()
                .putString("path", path)
                .putString("body", body)
                .putString("id", id)
                .putString("title", title)
                .putString("page", page)
                .putString("user", user)
                .putString("tag", tag)
                .build();
        } catch (IllegalStateException tooLong) {
            return false;
        }
        OneTimeWorkRequest.Builder send = new OneTimeWorkRequest.Builder(Send.class)
            .setInputData(wish)
            .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.SECONDS)
            .addTag(path.endsWith("/reply") ? REPLY : ALL)
            .addTag(OF + user);
        // (before Android 12 "at once" would need a notice of its own while it's sent)
        if (Build.VERSION.SDK_INT >= 31) send.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST);
        // (a task that's handed over again while the phone is still at it isn't asked for by two)
        if ("/task".equals(path)) WorkManager.getInstance(context).enqueueUniqueWork("add-" + id, ExistingWorkPolicy.KEEP, send.build());
        else WorkManager.getInstance(context).enqueue(send.build());
        return true;
    }

    /** What Kanbo said. status 0: nobody there. */
    static final class Answer {

        int status;
        String words = "";
    }

    /** One question to Kanbo, with this phone's key. Without a body it only asks; `id`: sent twice, done once. Never on the thread that draws. */
    static Answer ask(JSONObject me, String path, String body, String id, int patience) {
        Answer answer = new Answer();
        HttpURLConnection line = null;
        try {
            line = (HttpURLConnection) new URL(me.optString("api") + path).openConnection();
            line.setConnectTimeout(patience);
            line.setReadTimeout(patience);
            line.setRequestProperty("Authorization", "Bearer " + me.optString("key"));
            if (body != null) {
                line.setRequestMethod("POST");
                line.setDoOutput(true);
                line.setRequestProperty("Content-Type", "application/json");
                line.setRequestProperty("Idempotency-Key", id);
                line.getOutputStream().write(body.getBytes(StandardCharsets.UTF_8));
            }
            int status = line.getResponseCode();
            answer.words = read(status >= 400 ? line.getErrorStream() : line.getInputStream());
            answer.status = status;
        } catch (IOException nobody) {
            answer.status = 0;
        } finally {
            if (line != null) line.disconnect();
        }
        return answer;
    }

    /** One thing from Kanbo's answer: "id" of a task that was added, "message" when it wasn't. Empty: it doesn't say. */
    static String in(String words, String name) {
        try {
            JSONObject all = new JSONObject(words);
            return all.isNull(name) ? "" : all.optString(name);
        } catch (JSONException unread) {
            return "";
        }
    }

    private static String read(InputStream from) throws IOException {
        if (from == null) return "";
        ByteArrayOutputStream all = new ByteArrayOutputStream();
        byte[] some = new byte[2048];
        for (int n; (n = from.read(some)) > 0 && all.size() < 200_000; ) all.write(some, 0, n);
        return all.toString("UTF-8");
    }

    private static boolean connected(Context context) {
        ConnectivityManager net = context.getSystemService(ConnectivityManager.class);
        return net != null && net.getActiveNetwork() != null;
    }

    private static void again(Context context, Bundle said) {
        Data.Builder same = new Data.Builder();
        for (String one : said.keySet()) same.putString(one, said.getString(one));
        WorkManager.getInstance(context).enqueueUniqueWork(
            "again-" + said.getString("task"),
            ExistingWorkPolicy.REPLACE,
            new OneTimeWorkRequest.Builder(Again.class).setInputData(same.build()).setInitialDelay(1, TimeUnit.HOURS).addTag(ALL).build()
        );
    }

    /** Signed out: nothing here is for the next person. (A task or a reply they've written stays theirs: it goes once they're signed in here again) */
    static void forget(Context context) {
        WorkManager.getInstance(context).cancelAllWorkByTag(ALL);
        Brought.unhandAll(context);
        Places.forget(context);
    }

    /** Their account is gone: nothing they wrote goes off any more, a reply neither. */
    static void forgetAll(Context context, String user) {
        WorkManager.getInstance(context).cancelAllWorkByTag(OF + user);
    }

    /** "In 1 Hour", when the phone does it itself. */
    public static class Again extends Worker {

        public Again(@NonNull Context context, @NonNull WorkerParameters how) {
            super(context, how);
        }

        @NonNull
        @Override
        public Result doWork() {
            Map<String, String> said = new HashMap<>();
            for (Map.Entry<String, Object> one : getInputData().getKeyValueMap().entrySet()) said.put(one.getKey(), String.valueOf(one.getValue()));
            Notices.show(getApplicationContext(), said);
            return Result.success();
        }
    }

    /**
     * Asks Kanbo for it. Not now, or nobody there: again later, by the phone's own clock. A no is told to the person. A task that still has no
     * answer after all that isn't given up: it's asked for again when Kanbo is next open, and somebody it belongs to is signed in (Brought.adopt).
     */
    public static class Send extends Worker {

        public Send(@NonNull Context context, @NonNull WorkerParameters how) {
            super(context, how);
        }

        /** Whoever wrote it has to be signed in here first. A task waits with Brought; a reply waits here, and is looked at again within hours. */
        private Result later(JSONObject kept, String id, boolean reply) {
            if (kept != null) Brought.hand(getApplicationContext(), id, false);
            return reply ? Result.retry() : Result.success();
        }

        @NonNull
        @Override
        public Result doWork() {
            Context context = getApplicationContext();
            String path = getInputData().getString("path"), body = getInputData().getString("body"), tag = getInputData().getString("tag"), id = getInputData().getString("id"), title = getInputData().getString("title");
            JSONObject me = Notices.me(context), kept = "/task".equals(path) ? Brought.read(context, id) : null;
            if (kept != null) {
                body = kept.optString("body");
                title = kept.optString("title");
            }
            if (path == null || body == null) return Result.success();
            // (answered meanwhile)
            if (kept != null && (kept.has("task") || kept.optBoolean("no"))) return Result.success();
            boolean reply = path.endsWith("/reply");
            if (me == null || !open(context, Notices.or(getInputData().getString("user"), ""))) return later(kept, id, reply);
            Answer answer = ask(me, path, body, id, 20_000);
            int status = answer.status;
            String task = in(answer.words, "id");
            // (a task is in when Kanbo says under what id: its pictures wait for that)
            if (status >= 200 && status < 300 && (kept == null || !task.isEmpty() || Brought.count(kept) == 0)) {
                if (kept != null) Brought.answered(context, id, task, null);
                if ("/task".equals(path)) Places.heard(context, me.optString("user"), title, answer.words); // (it may not have gone where it was to)
                if (reply) Notices.clear(context, tag);
                TodayWidget.refresh(context);
                return Result.success();
            }
            if (status == 401) {
                if (!shut(context, me)) return Result.retry();
                // (a button pressed on a notice, such as Done: nothing of theirs is lost with it, so it's only told)
                if (reply) Notices.say(context, Notices.or(title, "Kanbo"), context.getString(R.string.notices_reply_out), Notices.or(getInputData().getString("page"), "/inbox"), tag, true);
                if (reply || kept != null) return later(kept, id, reply);
            } else if (!isNo(answer)) {
                if (getRunAttemptCount() < 20) return Result.retry();
                if (kept != null) return later(kept, id, false);
            }
            String why = reply ? context.getString(R.string.notices_no_reply, in(body, "body")) : in(answer.words, "message");
            if (kept != null) {
                Brought.answered(context, id, null, why);
                if (!why.isEmpty()) why = context.getString(R.string.notices_no_task, why);
            }
            Notices.say(context, Notices.or(title, "Kanbo"), Notices.or(why, context.getString(R.string.notices_no)), Notices.or(getInputData().getString("page"), "/inbox"), tag, false);
            return Result.success();
        }
    }
}
