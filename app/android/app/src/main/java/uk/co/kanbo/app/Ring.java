package uk.co.kanbo.app;

import android.Manifest;
import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationChannelCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import java.util.Arrays;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The end of a focus block, said by the phone when Kanbo isn't in front (src/lib/ring.ts, through RingPlugin). The iPhone's is RingPlugin.swift.
 *
 * To be woken on the second, Android wants a permission that people give in its settings, or one that Google keeps for clocks and calendars.
 * The first is asked for only where it's about a meeting (Meeting.java), as there's nothing else to go by there. This does without both, so three
 * things wake it, and the first one counts:
 * - an alarm with a window: by Android's own word up to ten minutes late while the phone is in use, and later when it lies still;
 * - an alarm that may go off while the phone lies still: within an hour by Android's own word, later when it saves its battery;
 * - the countdown, a quiet notice that stands there while a block runs. Android takes it away when it gets to nothing, and then, as far as
 *   phones have shown, tells Kanbo so. Nothing promises that it does, or how soon.
 * From Android 16 the countdown is a Live Update: on the lock screen, and as the time left at the top of the screen. It counts by itself, as it did.
 * There's no bar in it (Android's ProgressStyle): one only moves when Kanbo says so, and Kanbo sleeps while it stands there.
 * So the countdown is what people can go by, and the sound after it may come late. A restart of the phone takes all three away, and nothing is
 * said after it: Kanbo shows the block as finished when it's opened.
 */
public class Ring extends BroadcastReceiver {

    /** The kinds as the phone's own settings list them; both start with this. */
    static final String KIND = "focus";
    private static final String OVER = "focus", RUNNING = "focus-running";
    /** as a notice's name: its end, and the countdown to it */
    private static final String END = "focus-end", COUNTDOWN = "focus-countdown";
    private static final String WINDOW = "window", STILL = "still", GONE = "gone";
    /** the countdown may be gone a breath before its time */
    private static final long BREATH = 1500;

    @Override
    public void onReceive(Context context, Intent woken) {
        woke(context, Notices.or(woken.getAction(), ""));
    }

    /** What ends from now on, each at its own time, instead of what was set before. Returns the last end the phone has told of, for the page not to say it again. */
    static synchronized long set(Context context, JSONArray steps) {
        long now = System.currentTimeMillis();
        JSONArray coming = new JSONArray();
        for (int i = 0; steps != null && i < steps.length(); i++) {
            JSONObject one = steps.optJSONObject(i);
            if (one != null && one.optLong("at") > now) coming.put(one);
        }
        NotificationManagerCompat.from(context).cancel(END, 1);
        keep(context, coming);
        arm(context);
        return kept(context).getLong("said", 0);
    }

    /** Would the phone show it? Nobody is asked. */
    static boolean allowed(Context context) {
        NotificationManagerCompat phone = NotificationManagerCompat.from(context);
        channels(context, phone);
        NotificationChannelCompat over = phone.getNotificationChannelCompat(OVER);
        return phone.areNotificationsEnabled() && over != null && over.getImportance() != NotificationManagerCompat.IMPORTANCE_NONE;
    }

    private static synchronized void woke(Context context, String by) {
        long now = System.currentTimeMillis();
        JSONArray steps = steps(context), coming = new JSONArray();
        JSONObject over = null;
        for (int i = 0; i < steps.length(); i++) {
            JSONObject one = steps.optJSONObject(i);
            if (one.optLong("at") <= now + BREATH) over = one;
            else coming.put(one);
        }
        if (over == null) {
            // somebody swiped the countdown away: it stays away, and the end is still told. (Right after an end it's the last one's, which went by itself)
            if (GONE.equals(by) && steps.length() > 0 && now - kept(context).getLong("over", 0) > 5000) kept(context).edit().putLong("away", steps.optJSONObject(0).optLong("at")).apply();
            return;
        }
        // (read by app/ci/touch-android.mjs: which of the three it was, and how late)
        Log.i("kanbo-ring", "woken by " + by + ", " + (now - over.optLong("at")) + " ms after");
        keep(context, coming);
        kept(context).edit().putLong("over", now).apply();
        // in front the page says it (src/hooks/useFocusRing.ts)
        if (!RingPlugin.inFront()) {
            kept(context).edit().putLong("said", over.optLong("at")).apply();
            say(context, over);
        }
        arm(context);
    }

    // ---- what's kept: it has to outlive Kanbo, which the phone may shut at any time ----

    private static SharedPreferences kept(Context context) {
        return context.getSharedPreferences("focus", Context.MODE_PRIVATE);
    }

    private static JSONArray steps(Context context) {
        try {
            return new JSONArray(kept(context).getString("steps", "[]"));
        } catch (JSONException broken) {
            return new JSONArray();
        }
    }

    private static void keep(Context context, JSONArray steps) {
        kept(context).edit().putString("steps", steps.toString()).apply();
    }

    // ---- until then ----

    /** The next one: woken for it, and counted down to. With none left, neither. */
    private static void arm(Context context) {
        AlarmManager clock = context.getSystemService(AlarmManager.class);
        JSONObject next = steps(context).optJSONObject(0);
        if (next == null) {
            clock.cancel(wake(context, WINDOW));
            clock.cancel(wake(context, STILL));
            NotificationManagerCompat.from(context).cancel(COUNTDOWN, 1);
            return;
        }
        long at = next.optLong("at");
        clock.setWindow(AlarmManager.RTC_WAKEUP, at, 60_000, wake(context, WINDOW));
        clock.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, wake(context, STILL));
        if (kept(context).getLong("away", 0) == at) return;
        String words = Notices.or(next.optString("live"), context.getString(R.string.focus_hidden));
        post(
            context,
            COUNTDOWN,
            countdown(context, words, at)
                .setPublicVersion(countdown(context, context.getString(R.string.focus_hidden), at).build())
                .setContentIntent(open(context))
                .setDeleteIntent(wake(context, GONE))
        );
    }

    private static NotificationCompat.Builder countdown(Context context, String words, long at) {
        NotificationCompat.Builder notice = new NotificationCompat.Builder(context, RUNNING)
            .setSmallIcon(R.drawable.notice)
            .setColor(0xFF7655F8)
            .setContentTitle(words)
            .setCategory(NotificationCompat.CATEGORY_STOPWATCH)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setWhen(at)
            .setShowWhen(true)
            .setUsesChronometer(true)
            .setChronometerCountDown(true)
            .setTimeoutAfter(Math.max(1, at - System.currentTimeMillis()));
        // (only asked for: the phone decides, and whoever has switched Live Updates off for Kanbo has the countdown as it was)
        if (Build.VERSION.SDK_INT >= 36) notice.setRequestPromotedOngoing(true);
        return notice;
    }

    private static PendingIntent wake(Context context, String by) {
        // (in front of the phone's other errands: it's only ever a moment's work)
        Intent woken = new Intent(context, Ring.class).setAction(by).addFlags(Intent.FLAG_RECEIVER_FOREGROUND);
        return PendingIntent.getBroadcast(context, 0, woken, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    // ---- and then ----

    private static void say(Context context, JSONObject over) {
        String task = over.optString("body");
        NotificationCompat.Builder hidden = end(context, over).setContentTitle(context.getString(R.string.app_name)).setContentText(context.getString(R.string.focus_up));
        NotificationCompat.Builder notice = end(context, over).setContentTitle(over.optString("title")).setPublicVersion(hidden.build()).setContentIntent(open(context)).setAutoCancel(true);
        if (!task.isEmpty()) notice.setContentText(task);
        post(context, END, notice);
    }

    private static NotificationCompat.Builder end(Context context, JSONObject over) {
        return new NotificationCompat.Builder(context, OVER)
            .setSmallIcon(R.drawable.notice)
            .setColor(0xFF7655F8)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            // when it was over, also when it's said late
            .setWhen(over.optLong("at"))
            .setShowWhen(true);
    }

    /** The focus page, the way a link gets there (arrive, in src/lib/native.ts). */
    private static PendingIntent open(Context context) {
        Intent page = new Intent(Intent.ACTION_VIEW, Uri.parse("https://www.kanbo.co.uk/?focus=1"), context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(context, 0, page, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** The countdown in a kind of its own, which makes no sound and can be switched off by itself. */
    private static void channels(Context context, NotificationManagerCompat phone) {
        phone.createNotificationChannelsCompat(
            Arrays.asList(
                new NotificationChannelCompat.Builder(OVER, NotificationManagerCompat.IMPORTANCE_HIGH).setName(context.getString(R.string.notices_focus)).setShowBadge(false).build(),
                new NotificationChannelCompat.Builder(RUNNING, NotificationManagerCompat.IMPORTANCE_LOW).setName(context.getString(R.string.notices_focus_running)).setShowBadge(false).build()
            )
        );
    }

    private static void post(Context context, String tag, NotificationCompat.Builder notice) {
        NotificationManagerCompat phone = NotificationManagerCompat.from(context);
        channels(context, phone);
        if (Build.VERSION.SDK_INT >= 33 && ActivityCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return;
        phone.notify(tag, 1, notice.build());
    }
}
