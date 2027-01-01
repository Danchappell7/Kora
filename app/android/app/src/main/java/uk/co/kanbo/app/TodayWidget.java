package uk.co.kanbo.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Paint;
import android.net.Uri;
import android.os.Bundle;
import android.text.format.DateFormat;
import android.view.View;
import android.widget.RemoteViews;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.Locale;
import java.util.TimeZone;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Today's tasks on the Home Screen, ticked off without opening Kanbo. The function `device` gives them (GET /today) and does the ticks
 * (supabase/functions/_shared/device.ts), with this phone's own key. The iPhone's is app/ios/App/Widgets/.
 */
public class TodayWidget extends AppWidgetProvider {

    private static final String LOOK = "uk.co.kanbo.app.TODAY", TICK = "uk.co.kanbo.app.TICK";
    private static final int FLAGS = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
    private static final long MINUTE = 60_000;

    /** Something may have changed: Kanbo goes away, a task was added, somebody signs in or out. */
    static void refresh(Context context) {
        if (placed(context).length > 0) context.sendBroadcast(new Intent(context, TodayWidget.class).setAction(LOOK));
    }

    static int[] placed(Context context) {
        return AppWidgetManager.getInstance(context).getAppWidgetIds(new ComponentName(context, TodayWidget.class));
    }

    @Override
    public void onReceive(Context context, Intent said) {
        String task = said.getStringExtra("task");
        if (LOOK.equals(said.getAction())) later(() -> look(context));
        else if (TICK.equals(said.getAction()) && task != null) later(() -> tick(context, task));
        else super.onReceive(context, said);
    }

    /** Just put there, after the phone was switched on, and every half an hour (today_widget.xml). */
    @Override
    public void onUpdate(Context context, AppWidgetManager phone, int[] ids) {
        later(() -> {
            draw(context);
            look(context);
        });
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager phone, int id, Bundle size) {
        later(() -> draw(context));
    }

    /** Not on the thread that draws; and the phone lets Kanbo live until it's done. */
    private void later(Runnable what) {
        PendingResult end = goAsync();
        new Thread(() -> {
            try {
                what.run();
            } finally {
                if (end != null) end.finish();
            }
        }).start();
    }

    /* ---------------- what's in it ---------------- */

    /** As Kanbo gave it last, for whoever is signed in here. */
    private static JSONObject kept(Context context, JSONObject me) {
        try {
            JSONObject all = new JSONObject(context.getSharedPreferences("today", Context.MODE_PRIVATE).getString("all", "{}"));
            return me != null && me.optString("user").equals(all.optString("user")) ? all : null;
        } catch (JSONException broken) {
            return null;
        }
    }

    private static void keep(Context context, JSONObject all) {
        context.getSharedPreferences("today", Context.MODE_PRIVATE).edit().putString("all", all == null ? "{}" : all.toString()).commit();
    }

    private static void look(Context context) {
        JSONObject me = Notices.me(context), before = kept(context, me);
        if (me == null) keep(context, null);
        // what was ticked a moment ago stays where it is, struck through, so that a slip can be taken back
        else if (before == null || System.currentTimeMillis() - before.optLong("ticked") > MINUTE) {
            long since = System.currentTimeMillis();
            Press.Answer answer = Press.ask(me, "/today?place=all&timezone=" + Uri.encode(TimeZone.getDefault().getID()), null, null, 4_500);
            try {
                if (answer.status == 200) fresh(context, me, since, new JSONObject(answer.words).put("got", System.currentTimeMillis()));
                else if (answer.status == 401 && Press.shut(context, me)) fresh(context, me, since, new JSONObject().put("out", true));
            } catch (JSONException unread) {
                // the one before stays
            }
        }
        draw(context);
    }

    /** An answer from before a tick knows nothing of it: then what's there stays. */
    private static synchronized void fresh(Context context, JSONObject me, long since, JSONObject all) throws JSONException {
        JSONObject now = kept(context, me);
        if (now == null || now.optLong("ticked") < since) keep(context, all.put("user", me.optString("user")));
    }

    private static void tick(Context context, String task) {
        JSONObject me = Notices.me(context), item = item(kept(context, me), task);
        if (item != null) {
            boolean done = item.optBoolean("done");
            // struck through at once, and put back if Kanbo doesn't take it
            mark(context, me, task, !done, null, null);
            draw(context);
            String body = done ? "{\"was\":\"" + item.optString("was", "todo") + "\"}" : "{}";
            Press.Answer answer = Press.ask(me, "/task/" + task + (done ? "/reopen" : "/done"), body, UUID.randomUUID().toString(), 4_500);
            JSONObject said = new JSONObject();
            try {
                // (signed out on another device: none of it stands there any more, this tick neither)
                if (answer.status == 401 && Press.shut(context, me)) fresh(context, me, Long.MAX_VALUE, new JSONObject().put("out", true));
                said = new JSONObject(answer.words);
            } catch (JSONException none) {
                // then without words
            }
            if (answer.status >= 200 && answer.status < 300) mark(context, me, task, !done, said, null);
            else mark(context, me, task, done, null, answer.status == 0 ? context.getString(R.string.widget_not_saved) : Notices.or(said.optString("message"), context.getString(R.string.notices_no)));
        }
        draw(context);
    }

    private static synchronized void mark(Context context, JSONObject me, String task, boolean done, JSONObject said, String failed) {
        JSONObject all = kept(context, me), item = item(all, task);
        if (item == null) return;
        try {
            if (item.optBoolean("done") != done) {
                item.put("done", done);
                JSONArray days = all.getJSONArray("days");
                for (int d = 0; d < days.length(); d++) {
                    JSONObject day = days.getJSONObject(d);
                    if (item(new JSONObject().put("days", new JSONArray().put(day)), task) != null) day.put("left", Math.max(0, day.optInt("left") + (done ? -1 : 1)));
                }
            }
            // (when that made the next one of a series, its tick isn't taken back here: the next one is there already)
            if (said != null) item.put("was", said.optString("was", "todo")).put("again", done && said.has("next"));
            all.put("ticked", System.currentTimeMillis()).put("failed", failed == null ? "" : failed);
            keep(context, all);
        } catch (JSONException unread) {
            // the next look puts it right
        }
    }

    private static JSONObject item(JSONObject all, String task) {
        JSONArray days = all == null ? null : all.optJSONArray("days");
        for (int d = 0; days != null && d < days.length(); d++) {
            JSONArray items = days.optJSONObject(d) == null ? null : days.optJSONObject(d).optJSONArray("items");
            for (int i = 0; items != null && i < items.length(); i++) {
                JSONObject one = items.optJSONObject(i);
                if (one != null && task.equals(one.optString("id"))) return one;
            }
        }
        return null;
    }

    private static JSONObject today(JSONObject all) {
        JSONArray days = all == null ? null : all.optJSONArray("days");
        for (int d = 0; days != null && d < days.length(); d++) {
            JSONObject day = days.optJSONObject(d);
            if (day != null && LocalDate.now().toString().equals(day.optString("date"))) return day;
        }
        return null;
    }

    /* ---------------- how it looks ---------------- */

    private static void draw(Context context) {
        AppWidgetManager phone = AppWidgetManager.getInstance(context);
        int[] ids = placed(context);
        if (ids.length == 0) return;
        JSONObject me = Notices.me(context), all = kept(context, me);
        for (int id : ids) {
            int height = phone.getAppWidgetOptions(id).getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0);
            phone.updateAppWidget(id, page(context, me, all, height > 0 ? height : 180));
        }
        // a minute after a tick it goes; at midnight it's another day
        long next = LocalDate.now().plusDays(1).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli(), ticked = all == null ? 0 : all.optLong("ticked");
        if (System.currentTimeMillis() - ticked <= MINUTE) next = Math.min(next, ticked + MINUTE);
        AlarmManager clock = context.getSystemService(AlarmManager.class);
        if (clock != null) clock.set(AlarmManager.RTC, next + 1_000, PendingIntent.getBroadcast(context, 0, new Intent(context, TodayWidget.class).setAction(LOOK), FLAGS));
    }

    private static RemoteViews page(Context context, JSONObject me, JSONObject all, int height) {
        RemoteViews page = new RemoteViews(context.getPackageName(), R.layout.widget_today);
        page.setOnClickPendingIntent(android.R.id.background, open(context, "/today"));
        page.setOnClickPendingIntent(R.id.widget_add, PendingIntent.getActivity(context, 0, new Intent(context, Capture.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), FLAGS));
        JSONObject day = today(all);
        JSONArray items = day == null || day.optJSONArray("items") == null ? new JSONArray() : day.optJSONArray("items");
        int left = day == null ? 0 : day.optInt("left"), room = Math.max(1, (height - 64) / 40), open = 0, done = 0;
        if (items.length() > room && room > 1) room--; // (the line that says how many more there are)
        page.removeAllViews(R.id.widget_rows);
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            if (item.optBoolean("done")) done++;
            if (i >= room) continue;
            if (!item.optBoolean("done")) open++;
            page.addView(R.id.widget_rows, row(context, item));
        }
        boolean out = me == null || (all != null && all.optBoolean("out"));
        String says = out ? context.getString(R.string.widget_sign_in) : day == null ? context.getString(R.string.widget_waiting) : items.length() > 0 && (left > 0 || done > 0) ? "" : context.getString(R.string.widget_none);
        page.setTextViewText(R.id.widget_says, says);
        page.setViewVisibility(R.id.widget_says, says.isEmpty() ? View.GONE : View.VISIBLE);
        page.setTextViewText(R.id.widget_left, beside(context, all, day, left, done));
        page.setTextViewText(R.id.widget_more, context.getString(R.string.widget_more, left - open));
        page.setViewVisibility(R.id.widget_more, left > open && !out ? View.VISIBLE : View.GONE);
        return page;
    }

    /** Beside "Today": why a tick didn't save, that it's an old list, or how many are left. */
    private static String beside(Context context, JSONObject all, JSONObject day, int left, int done) {
        if (all == null || day == null) return "";
        if (!all.optString("failed").isEmpty()) return all.optString("failed");
        long got = all.optLong("got");
        if (System.currentTimeMillis() - got > 180 * MINUTE) return context.getString(R.string.widget_updated, clock(context, LocalTime.from(Instant.ofEpochMilli(got).atZone(ZoneId.systemDefault()))));
        return left > 0 ? context.getString(R.string.widget_left, left) : done > 0 ? context.getString(R.string.widget_clear) : "";
    }

    private static RemoteViews row(Context context, JSONObject item) {
        String task = item.optString("id"), title = item.optString("title");
        boolean done = item.optBoolean("done"), late = !done && item.optBoolean("overdue");
        RemoteViews row = new RemoteViews(context.getPackageName(), R.layout.widget_row);
        row.setTextViewText(R.id.row_title, title);
        row.setInt(R.id.row_title, "setPaintFlags", Paint.ANTI_ALIAS_FLAG | (done ? Paint.STRIKE_THRU_TEXT_FLAG : 0));
        String when = "";
        try {
            if (!done && !late && !item.isNull("time")) when = clock(context, LocalTime.parse(item.optString("time")));
        } catch (DateTimeParseException unread) {
            // then without a time
        }
        row.setTextViewText(R.id.row_when, when);
        row.setViewVisibility(R.id.row_when, when.isEmpty() ? View.GONE : View.VISIBLE);
        row.setViewVisibility(R.id.row_late, late ? View.VISIBLE : View.GONE);
        row.setImageViewResource(R.id.row_ring, done ? R.drawable.ring_on : R.drawable.ring_off);
        row.setContentDescription(R.id.row_ring, context.getString(done ? R.string.widget_untick : R.string.widget_tick, title));
        if (!item.optBoolean("again")) {
            Intent tick = new Intent(context, TodayWidget.class).setAction(TICK).setData(Uri.parse("kanbo-tick:" + task)).putExtra("task", task);
            row.setOnClickPendingIntent(R.id.row_ring, PendingIntent.getBroadcast(context, 0, tick, FLAGS));
        }
        row.setOnClickPendingIntent(R.id.row_open, open(context, Notices.or(item.optString("path"), "/today")));
        return row;
    }

    /** A page of Kanbo, which gets there as a link does (arrive, in src/lib/native.ts). */
    private static PendingIntent open(Context context, String path) {
        return PendingIntent.getActivity(context, 0, new Intent(Intent.ACTION_VIEW, Uri.parse("https://www.kanbo.co.uk" + path), context, MainActivity.class), FLAGS);
    }

    private static String clock(Context context, LocalTime time) {
        return time.format(DateTimeFormatter.ofPattern(DateFormat.is24HourFormat(context) ? "HH:mm" : "h:mm a", Locale.UK));
    }
}
