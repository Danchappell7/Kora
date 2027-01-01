package uk.co.kanbo.app;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.service.notification.StatusBarNotification;
import android.text.format.DateFormat;
import android.util.Log;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationChannelCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Before a meeting the phone says so, with a button to join it. Kanbo's page plans them (src/lib/beforeMeeting.ts, through MeetingPlugin); they're kept here,
 * and the phone is only ever asked to wake this for the next one. The iPhone's is MeetingPlugin.swift.
 *
 * Woken as Ring is, it can be late: by Android's own word up to ten minutes while the phone is in use, and up to an hour or more when it lies still
 * or saves its battery. To be on time Kanbo has to be allowed "Alarms & reminders", which is for the person to give (Settings › Notifications says
 * so, and opens Android's page for it: app/README.md). Where it's allowed there's a third alarm, which is exact. What's said is worked out when it's
 * said, either way. A restart of the phone takes alarms away, and a new version of Kanbo may: this is told of both, and of that permission being
 * given, and asks for them again.
 */
public class Meeting extends BroadcastReceiver {

    /** The kind, as the phone's own settings list it. */
    static final String KIND = "meeting";
    private static final String WINDOW = "window", STILL = "still", EXACT = "exact";
    /** An iPhone has room for no more; here it's only so that the two do the same. */
    private static final int MOST = 40;
    private static final long MINUTE = 60_000;
    /** The phone was this late, and the meeting has begun: still of use to somebody who's missing it. Later than that it isn't said. */
    private static final long BEGUN = 10 * MINUTE;

    @Override
    public void onReceive(Context context, Intent woken) {
        woke(context, Notices.or(woken.getAction(), ""));
    }

    /** What to tell of from now on, instead of what was set before. What's shown already stays while its meeting lasts, without its name once names aren't to be shown. */
    static synchronized void set(Context context, JSONArray steps) {
        long now = System.currentTimeMillis();
        Set<String> waited = new HashSet<>(), all = new HashSet<>();
        Map<String, JSONObject> bare = new HashMap<>();
        JSONArray before = steps(context), coming = new JSONArray();
        for (int i = 0; i < before.length(); i++) waited.add(before.optJSONObject(i).optString("id"));
        for (int i = 0; steps != null && i < steps.length(); i++) {
            JSONObject one = steps.optJSONObject(i);
            if (one == null) continue;
            String id = one.optString("id");
            all.add(id);
            if (one.optString("title").isEmpty()) bare.put(id, one);
            // (one whose time has come, and that the phone is still late with, isn't lost)
            if ((one.optLong("at") > now || waited.contains(id)) && coming.length() < MOST) coming.put(one);
        }
        NotificationManager phone = context.getSystemService(NotificationManager.class);
        for (StatusBarNotification shown : phone.getActiveNotifications()) {
            if (!KIND.equals(shown.getNotification().getChannelId())) continue;
            String tag = Notices.or(shown.getTag(), "");
            if (!all.contains(tag)) phone.cancel(shown.getTag(), shown.getId());
            else if (bare.containsKey(tag)) {
                CharSequence was = shown.getNotification().extras.getCharSequence(Notification.EXTRA_TITLE);
                if (was == null || !was.toString().equals(context.getString(R.string.meeting_one))) say(context, bare.get(tag), now, true);
            }
        }
        keep(context, coming);
        arm(context);
    }

    /** Would the phone show it? Nobody is asked. */
    static boolean allowed(Context context) {
        NotificationManagerCompat phone = NotificationManagerCompat.from(context);
        channel(context, phone);
        NotificationChannelCompat kind = phone.getNotificationChannelCompat(KIND);
        return phone.areNotificationsEnabled() && kind != null && kind.getImportance() != NotificationManagerCompat.IMPORTANCE_NONE;
    }

    /** May Kanbo be on time? Before Android 12 every app may; from then on somebody has to have allowed it. Nobody is asked. */
    static boolean exact(Context context) {
        return Build.VERSION.SDK_INT < 31 || context.getSystemService(AlarmManager.class).canScheduleExactAlarms();
    }

    private static synchronized void woke(Context context, String by) {
        long now = System.currentTimeMillis();
        JSONArray steps = steps(context), coming = new JSONArray();
        for (int i = 0; i < steps.length(); i++) {
            JSONObject one = steps.optJSONObject(i);
            if (one.optLong("at") > now) {
                coming.put(one);
                continue;
            }
            // (read by app/ci/touch-android.mjs: what woke it, and how late)
            Log.i("kanbo-meeting", "woken by " + by + ", " + (now - one.optLong("at")) + " ms after");
            if (now < one.optLong("starts") + BEGUN && now < one.optLong("ends")) say(context, one, now, false);
        }
        keep(context, coming);
        arm(context);
    }

    // ---- what's kept: it has to outlive Kanbo, which the phone may shut at any time ----

    private static SharedPreferences kept(Context context) {
        return context.getSharedPreferences("meetings", Context.MODE_PRIVATE);
    }

    private static JSONArray steps(Context context) {
        try {
            return new JSONArray(kept(context).getString("steps", "[]"));
        } catch (JSONException broken) {
            return new JSONArray();
        }
    }

    private static void keep(Context context, JSONArray steps) {
        if (steps.length() == 0) kept(context).edit().clear().apply();
        else kept(context).edit().putString("steps", steps.toString()).apply();
    }

    // ---- until then ----

    /** Woken for the next one. With none left, not at all. */
    private static void arm(Context context) {
        AlarmManager clock = context.getSystemService(AlarmManager.class);
        JSONArray steps = steps(context);
        long at = Long.MAX_VALUE;
        for (int i = 0; i < steps.length(); i++) at = Math.min(at, steps.optJSONObject(i).optLong("at"));
        if (steps.length() == 0) {
            clock.cancel(wake(context, WINDOW));
            clock.cancel(wake(context, STILL));
            clock.cancel(wake(context, EXACT));
            return;
        }
        clock.setWindow(AlarmManager.RTC_WAKEUP, at, MINUTE, wake(context, WINDOW));
        clock.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, wake(context, STILL));
        // (beside those two, not instead of them: when somebody takes the permission back, Android throws the exact one away and tells nobody)
        if (exact(context)) {
            try {
                clock.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, wake(context, EXACT));
            } catch (SecurityException takenBack) {
                // a moment ago: then the other two
            }
        }
    }

    private static PendingIntent wake(Context context, String by) {
        // (in front of the phone's other errands: it's only ever a moment's work)
        Intent woken = new Intent(context, Meeting.class).setAction(by).addFlags(Intent.FLAG_RECEIVER_FOREGROUND);
        return PendingIntent.getBroadcast(context, 0, woken, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    // ---- and then ----

    /** `again`: it's on the screen already, and is only written anew. */
    private static void say(Context context, JSONObject one, long now, boolean again) {
        NotificationManagerCompat phone = NotificationManagerCompat.from(context);
        channel(context, phone);
        if (Build.VERSION.SDK_INT >= 33 && ActivityCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return;
        String id = one.optString("id");
        NotificationCompat.Builder hidden = plain(context, one).setContentTitle(context.getString(R.string.app_name)).setContentText(context.getString(R.string.meeting_hidden));
        NotificationCompat.Builder notice = plain(context, one)
            .setContentTitle(Notices.or(one.optString("title"), context.getString(R.string.meeting_one)))
            .setContentText(words(context, one.optLong("starts"), now))
            .setPublicVersion(hidden.build())
            .setContentIntent(open(context, "https://www.kanbo.co.uk/today", MainActivity.class))
            .setAutoCancel(true)
            .setOnlyAlertOnce(again)
            // (gone by itself once the meeting is over)
            .setTimeoutAfter(Math.max(MINUTE, one.optLong("ends") - now));
        Uri link = address(one.optString("join"));
        if (link != null) notice.addAction(new NotificationCompat.Action.Builder(0, context.getString(R.string.meeting_join), open(context, link.toString(), null)).build());
        phone.notify(id, 1, notice.build());
    }

    /** "In 10 minutes, at 10:00": from now, and as this phone writes the time where it is now. */
    private static String words(Context context, long starts, long now) {
        String time = DateFormat.getTimeFormat(context).format(new Date(starts));
        long left = Math.round((starts - now) / (double) MINUTE);
        if (now >= starts) return context.getString(R.string.meeting_begun, time);
        return left < 1 ? context.getString(R.string.meeting_now, time) : left == 1 ? context.getString(R.string.meeting_in_one, time) : context.getString(R.string.meeting_in, (int) left, time);
    }

    private static NotificationCompat.Builder plain(Context context, JSONObject one) {
        return new NotificationCompat.Builder(context, KIND)
            .setSmallIcon(R.drawable.notice)
            .setColor(0xFF7655F8)
            .setCategory(NotificationCompat.CATEGORY_EVENT)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setShowWhen(false);
    }

    /** Kanbo's own page, the way a link gets there (arrive, in src/lib/native.ts); or, with no window named, whichever app the address belongs to (Meet, Zoom, Teams, the browser). */
    private static PendingIntent open(Context context, String address, Class<?> window) {
        Intent page = new Intent(Intent.ACTION_VIEW, Uri.parse(address)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (window != null) page.setClass(context, window);
        else page.addCategory(Intent.CATEGORY_BROWSABLE);
        return PendingIntent.getActivity(context, 0, page, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** Only the web's own kind of address, and a safe one. */
    private static Uri address(String link) {
        Uri to = Uri.parse(Notices.or(link, ""));
        return "https".equalsIgnoreCase(to.getScheme()) && !Notices.or(to.getHost(), "").isEmpty() && to.getUserInfo() == null ? to : null;
    }

    private static void channel(Context context, NotificationManagerCompat phone) {
        phone.createNotificationChannel(new NotificationChannelCompat.Builder(KIND, NotificationManagerCompat.IMPORTANCE_HIGH).setName(context.getString(R.string.notices_meeting)).setShowBadge(false).build());
    }
}
