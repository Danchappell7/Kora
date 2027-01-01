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
import java.util.HashMap;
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

    private static final String ALL = "kanbo-press";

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
            Notices.say(context, Notices.or(said.getString("title"), "Kanbo"), context.getString(R.string.notices_no), Notices.or(said.getString("url"), "/inbox"), tag, false);
            return;
        }
        if (!"reply".equals(what)) Notices.clear(context, tag);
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
            .addTag(ALL);
        // (before Android 12 "at once" would need a notice of its own while it's sent)
        if (Build.VERSION.SDK_INT >= 31) send.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST);
        WorkManager.getInstance(context).enqueue(send.build());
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

    /** The id of a task that was added, from Kanbo's answer. */
    static String added(String words) {
        try {
            return new JSONObject(words).optString("id");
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

    /** Signed out: nothing here is for the next person. */
    static void forget(Context context) {
        WorkManager.getInstance(context).cancelAllWorkByTag(ALL);
        Brought.unhandAll(context);
        Places.forget(context);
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

    /** Asks Kanbo for it. Not now, or nobody there: again later, by the phone's own clock. A no is told to the person. */
    public static class Send extends Worker {

        public Send(@NonNull Context context, @NonNull WorkerParameters how) {
            super(context, how);
        }

        @NonNull
        @Override
        public Result doWork() {
            Context context = getApplicationContext();
            String path = getInputData().getString("path"), body = getInputData().getString("body"), tag = getInputData().getString("tag");
            JSONObject me = Notices.me(context);
            if (me == null || path == null || body == null || !me.optString("user").equals(getInputData().getString("user"))) return Result.success();
            Answer answer = ask(me, path, body, getInputData().getString("id"), 20_000);
            int status = answer.status;
            boolean reply = path.endsWith("/reply");
            if (status >= 200 && status < 300) {
                if ("/task".equals(path)) Brought.answered(context, getInputData().getString("id"), added(answer.words)); // (its pictures wait for this)
                if ("/task".equals(path)) Places.heard(context, me.optString("user"), getInputData().getString("title"), answer.words); // (it may not have gone where it was to)
                if (reply) Notices.clear(context, tag);
                TodayWidget.refresh(context);
                return Result.success();
            }
            if ((status == 0 || status == 429 || status >= 500) && getRunAttemptCount() < 20) return Result.retry();
            if ("/task".equals(path)) Brought.answered(context, getInputData().getString("id"), null);
            String why = "";
            try {
                why = reply ? context.getString(R.string.notices_no_reply, new JSONObject(body).optString("body")) : new JSONObject(answer.words).optString("message");
            } catch (JSONException none) {
                // the plain words then
            }
            Notices.say(context, Notices.or(getInputData().getString("title"), "Kanbo"), Notices.or(why, context.getString(R.string.notices_no)), Notices.or(getInputData().getString("page"), "/inbox"), tag, false);
            return Result.success();
        }
    }
}
