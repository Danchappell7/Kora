package uk.co.kanbo.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.service.notification.StatusBarNotification;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationChannelCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.RemoteInput;
import java.util.Arrays;
import java.util.Map;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Kanbo's notices on an Android phone. What comes in is written by supabase/functions/_shared/phonepush.ts and drawn here; what the buttons
 * under one ask for is done by Press. The iPhone's side is Notices.swift.
 */
final class Notices {

    private Notices() {}

    /** Who's signed in on this phone, and its own key: {"key":"kanbo_dk_…","user":"<id>","api":"https://…/functions/v1/device"}, kept by src/lib/phoneNotices.ts. */
    static JSONObject me(Context context) {
        try {
            String kept = new Kept(context).get("kanbo-phone");
            return kept == null ? null : new JSONObject(kept);
        } catch (JSONException broken) {
            return null;
        }
    }

    static boolean isFor(Context context, String user) {
        JSONObject me = me(context);
        return me != null && user != null && user.equals(me.optString("user"));
    }

    /** The kinds as the phone's own settings list them (channelOf, in phonepush.ts, says which is which). */
    private static void channels(Context context, NotificationManagerCompat phone) {
        phone.createNotificationChannelsCompat(
            Arrays.asList(
                channel("people", context.getString(R.string.notices_people), NotificationManagerCompat.IMPORTANCE_HIGH),
                channel("tasks", context.getString(R.string.notices_tasks), NotificationManagerCompat.IMPORTANCE_DEFAULT),
                channel("today", context.getString(R.string.notices_today), NotificationManagerCompat.IMPORTANCE_HIGH),
                channel("crm", context.getString(R.string.notices_crm), NotificationManagerCompat.IMPORTANCE_DEFAULT)
            )
        );
    }

    private static NotificationChannelCompat channel(String id, String name, int how) {
        return new NotificationChannelCompat.Builder(id, how).setName(name).build();
    }

    /** One that came in. For somebody who isn't signed in here (any more), nothing. */
    static void show(Context context, Map<String, String> said) {
        if (!isFor(context, said.get("user"))) return;
        String title = or(said.get("title"), "Kanbo"), task = said.get("task"), tag = or(said.get("tag"), "kanbo"), channel = or(said.get("channel"), "people");
        NotificationCompat.Builder notice = plain(context, channel, title, or(said.get("body"), ""), or(said.get("url"), "/inbox"), tag);
        try {
            int count = Integer.parseInt(or(said.get("count"), "0"));
            if (count > 0) notice.setNumber(count);
        } catch (NumberFormatException none) {
            // then without a number
        }
        String buttons = or(said.get("buttons"), "");
        Bundle all = new Bundle();
        for (Map.Entry<String, String> one : said.entrySet()) all.putString(one.getKey(), one.getValue());
        if ("approve".equals(buttons)) {
            // (it can't be taken back, so the phone has to be unlocked first. Before Android 12 it can't be asked for that: there the notice only opens the task)
            if (Build.VERSION.SDK_INT >= 31 && said.get("approval") != null && said.get("asked") != null) notice.addAction(button(context, all, tag, "approve", R.string.notices_approve, true));
        } else if ("answer".equals(buttons)) {
            if (said.get("crm") != null) notice.addAction(button(context, all, tag, "reply", R.string.notices_reply, true));
        } else if (task != null) {
            if ("due".equals(buttons)) notice.addAction(button(context, all, tag, "done", R.string.notices_done, false));
            if ("talk".equals(buttons)) notice.addAction(button(context, all, tag, "reply", R.string.notices_reply, true));
            if ("today".equals(buttons)) notice.addAction(button(context, all, tag, "today", R.string.notices_add_today, false));
            if (!buttons.isEmpty()) notice.addAction(button(context, all, tag, "hour", R.string.notices_hour, false));
            if ("due".equals(buttons)) notice.addAction(button(context, all, tag, "move", R.string.notices_move, true));
        }
        post(context, tag, notice);
    }

    /** Written on this phone, for this phone: nothing of it goes anywhere. */
    static void say(Context context, String title, String words, String page, String tag, boolean quietly) {
        post(context, tag, plain(context, "people", title, words, page, tag).setSilent(quietly));
    }

    /** With nothing unread any more, what was about the Inbox goes from the phone's list; what's due stays, and so do a focus block's (Ring) and a meeting's. */
    static void read(Context context) {
        NotificationManager phone = context.getSystemService(NotificationManager.class);
        for (StatusBarNotification one : phone.getActiveNotifications()) {
            String kind = or(one.getNotification().getChannelId(), "");
            if (!"today".equals(kind) && !kind.startsWith(Ring.KIND) && !Meeting.KIND.equals(kind)) phone.cancel(one.getTag(), one.getId());
        }
    }

    private static NotificationCompat.Builder plain(Context context, String channel, String title, String body, String page, String tag) {
        String path = page.startsWith("/") && !page.startsWith("//") ? page : "/inbox";
        // the same way a link takes (arrive, in src/lib/native.ts)
        Intent open = new Intent(Intent.ACTION_VIEW, Uri.parse("https://www.kanbo.co.uk" + path), context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        Notification hidden = new NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.notice)
            .setColor(0xFF7655F8)
            .setContentTitle("Kanbo")
            .setContentText(context.getString("today".equals(channel) ? R.string.notices_hidden_task : R.string.notices_hidden))
            .build();
        return new NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.notice)
            .setColor(0xFF7655F8)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(hidden)
            .setContentIntent(PendingIntent.getActivity(context, tag.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
    }

    private static NotificationCompat.Action button(Context context, Bundle said, String tag, String what, int words, boolean unlocked) {
        // (its own address for each task and button: Android would hand one task's reply to another)
        Intent press = new Intent(context, Press.class).setData(Uri.parse("kanbo:" + Uri.encode(tag) + "/" + what)).putExtra("what", what).putExtra("said", said);
        boolean writes = "reply".equals(what);
        PendingIntent go = PendingIntent.getBroadcast(context, 0, press, PendingIntent.FLAG_UPDATE_CURRENT | (!writes ? PendingIntent.FLAG_IMMUTABLE : Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0));
        NotificationCompat.Action.Builder button = new NotificationCompat.Action.Builder(0, context.getString(words), go).setAuthenticationRequired(unlocked).setShowsUserInterface(false);
        if (writes) button
            .addRemoteInput(new RemoteInput.Builder("words").setLabel(context.getString(R.string.notices_write)).build())
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY);
        return button.build();
    }

    private static void post(Context context, String tag, NotificationCompat.Builder notice) {
        NotificationManagerCompat phone = NotificationManagerCompat.from(context);
        channels(context, phone);
        if (Build.VERSION.SDK_INT >= 33 && ActivityCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return;
        phone.notify(tag, 1, notice.build());
    }

    static void clear(Context context, String tag) {
        NotificationManagerCompat.from(context).cancel(tag, 1);
    }

    static String or(String said, String otherwise) {
        return said == null || said.isEmpty() ? otherwise : said;
    }
}
