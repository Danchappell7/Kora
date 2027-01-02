package uk.co.kanbo.app;

import android.Manifest;
import android.app.StatusBarManager;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import androidx.activity.result.ActivityResultLauncher;
import androidx.appcompat.app.AppCompatDelegate;
import androidx.browser.auth.AuthTabIntent;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.File;

/** What Kanbo asks of an Android phone that Capacitor's own plugins don't do. The page's side is src/lib/native.ts, the iPhone's is KanboPlugin.swift. */
@CapacitorPlugin(name = "Kanbo", permissions = @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notices"))
public class KanboPlugin extends Plugin {

    /* ---------------- signing in ---------------- */

    private ActivityResultLauncher<Intent> window;
    private PluginCall waiting;

    @Override
    public void load() {
        window = AuthTabIntent.registerActivityResultLauncher(getActivity(), (back) -> {
            PluginCall call = waiting;
            waiting = null;
            if (call == null) return;
            JSObject answer = new JSObject();
            if (back.resultCode == AuthTabIntent.RESULT_OK && back.resultUri != null) answer.put("url", back.resultUri.toString());
            call.resolve(answer);
        });
    }

    /**
     * The phone's browser over the app: Google and the others refuse a page inside one. Answers with the address it ended on, or without one
     * when the person closed it. (A browser without such a window opens a tab instead, and the address then arrives as a link to the app.)
     */
    @PluginMethod
    public void signIn(PluginCall call) {
        Uri url = Uri.parse(call.getString("url", ""));
        if (!"https".equals(url.getScheme()) && !"localhost".equals(url.getHost())) {
            call.reject("That isn't an address");
            return;
        }
        getActivity().runOnUiThread(() -> {
            if (waiting != null) waiting.resolve();
            waiting = call;
            try {
                new AuthTabIntent.Builder().build().launch(window, url, getContext().getPackageName());
            } catch (RuntimeException none) {
                waiting = null;
                call.reject("There's no browser on this phone");
            }
        });
    }

    /* ---------------- light and dark ---------------- */

    /** The date pickers, the phone's own menus and the strip behind the clock follow Kanbo's look: "light", "dark", or whatever the phone is set to. */
    @PluginMethod
    public void look(PluginCall call) {
        String theme = call.getString("theme", "");
        int paper = Color.parseColor(call.getString("paper", "#ffffff"));
        getActivity().runOnUiThread(() -> {
            AppCompatDelegate.setDefaultNightMode(
                "dark".equals(theme) ? AppCompatDelegate.MODE_NIGHT_YES : "light".equals(theme) ? AppCompatDelegate.MODE_NIGHT_NO : AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM
            );
            getActivity().getWindow().getDecorView().setBackgroundColor(paper);
            call.resolve();
        });
    }

    /* ---------------- notices (Notices.java draws them, Press.java does what their buttons ask for) ---------------- */

    /** May Kanbo show any: "on", "off" or "ask". With ask: true the phone asks the person first, if it hasn't yet. */
    @PluginMethod
    public void notices(PluginCall call) {
        if ("ask".equals(allowed()) && Boolean.TRUE.equals(call.getBoolean("ask", false))) requestPermissionForAlias("notices", call, "answered");
        else answered(call);
    }

    @PermissionCallback
    private void answered(PluginCall call) {
        call.resolve(new JSObject().put("state", allowed()));
    }

    private String allowed() {
        if (NotificationManagerCompat.from(getContext()).areNotificationsEnabled()) return "on";
        if (Build.VERSION.SDK_INT < 33) return "off";
        PermissionState now = getPermissionState("notices");
        return now == PermissionState.PROMPT || now == PermissionState.PROMPT_WITH_RATIONALE ? "ask" : "off";
    }

    /** Where Google finds this phone. Without Google's services, or before Kanbo's own values are in the app, nowhere. */
    @PluginMethod
    public void address(PluginCall call) {
        try {
            FirebaseMessaging.getInstance()
                .getToken()
                .addOnCompleteListener((asked) -> {
                    if (asked.isSuccessful() && asked.getResult() != null) call.resolve(new JSObject().put("handle", asked.getResult()).put("kind", "fcm").put("env", "production"));
                    else call.reject("Google gave no address");
                });
        } catch (RuntimeException notHere) {
            // (Google brings a test phone nothing: app/ci/touch-android.mjs does)
            boolean test = (getContext().getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
            if (test) call.resolve(new JSObject().put("handle", "a-test-phone").put("kind", "fcm").put("env", "production"));
            else call.reject("Google's messages aren't set up in this app");
        }
    }

    /** How much is unread. The number on an icon is Android's own: how many notices there are. */
    @PluginMethod
    public void unread(PluginCall call) {
        Integer count = call.getInt("count", 0);
        if (count != null && count == 0) Notices.read(getContext());
        call.resolve();
    }

    /**
     * "Take a photo" has the camera write into a folder of Kanbo's own (createImageFile, in Capacitor's BridgeWebChromeClient), and nobody empties
     * it: each as large as the camera makes it, with the place in it. Kanbo has sent a smaller one by then. Never on the thread that draws.
     */
    static void photos(Context context, long before) {
        File folder = context.getExternalFilesDir(Environment.DIRECTORY_PICTURES);
        File[] all = folder == null ? null : folder.listFiles();
        if (all == null) return;
        // (one that can't be removed now is tried again the next time)
        for (File one : all) if (one.isFile() && one.lastModified() < before) one.delete();
    }

    /** Somebody signs out: nothing of theirs stays on the screen, or is sent later. */
    @PluginMethod
    public void leave(PluginCall call) {
        NotificationManagerCompat.from(getContext()).cancelAll();
        Press.forget(getContext());
        Meeting.set(getContext(), null);
        photos(getContext(), Long.MAX_VALUE);
        try {
            FirebaseMessaging.getInstance().deleteToken();
        } catch (RuntimeException notHere) {
            // there was none
        }
        call.resolve();
    }

    /** The phone's own page about Kanbo's notices. */
    @PluginMethod
    public void noticeSettings(PluginCall call) {
        getActivity().startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName()));
        call.resolve();
    }

    /* ---------------- outside Kanbo: the Home Screen, and the quick settings (src/components/integrations/OnThisPhone.tsx, src/lib/phoneOffers.ts) ---------------- */

    /** What this phone lets an app offer by itself, and whether today's tasks are on its Home Screen already. */
    @PluginMethod
    public void offers(PluginCall call) {
        call.resolve(
            new JSObject()
                .put("widget", AppWidgetManager.getInstance(getContext()).isRequestPinAppWidgetSupported())
                .put("tile", Build.VERSION.SDK_INT >= 33)
                .put("there", TodayWidget.placed(getContext()).length > 0)
        );
    }

    /** Is there a CRM for whoever is in? Then "Scan a card" is under Kanbo's icon, also while Kanbo is closed (src/lib/scanOffer.ts). */
    @PluginMethod
    public void scan(PluginCall call) {
        if (MainActivity.offer(getContext().getApplicationContext(), Boolean.TRUE.equals(call.getBoolean("open", false)))) call.resolve();
        else call.reject("The phone didn't take it");
    }

    /** Offers to put "Add a task" among the quick settings: the phone asks the person. Answers whether it's there now. */
    @PluginMethod
    public void tile(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33) {
            call.resolve(new JSObject().put("added", false));
            return;
        }
        getContext()
            .getSystemService(StatusBarManager.class)
            .requestAddTileService(
                new ComponentName(getContext(), AddTile.class),
                getContext().getString(R.string.capture_task),
                Icon.createWithResource(getContext(), R.drawable.add),
                getContext().getMainExecutor(),
                (said) -> call.resolve(new JSObject().put("added", said == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED || said == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED))
            );
    }

    /** Offers to put today's tasks on the Home Screen: the phone asks the person. Answers whether it could ask. */
    @PluginMethod
    public void widget(PluginCall call) {
        AppWidgetManager phone = AppWidgetManager.getInstance(getContext());
        boolean asked = phone.isRequestPinAppWidgetSupported() && phone.requestPinAppWidget(new ComponentName(getContext(), TodayWidget.class), null, null);
        call.resolve(new JSObject().put("asked", asked));
    }

    /* ---------------- kept on this phone, and only this one (Kept.java) ---------------- */

    @PluginMethod
    public void keep(PluginCall call) {
        try {
            new Kept(getContext()).put(call.getString("key", ""), call.getString("value", ""));
            if ("kanbo-phone".equals(call.getString("key"))) TodayWidget.refresh(getContext());
            call.resolve();
        } catch (Exception e) {
            call.reject("The phone couldn't keep it", e);
        }
    }

    @PluginMethod
    public void kept(PluginCall call) {
        String value = new Kept(getContext()).get(call.getString("key", ""));
        call.resolve(value == null ? new JSObject() : new JSObject().put("value", value));
    }

    @PluginMethod
    public void forget(PluginCall call) {
        new Kept(getContext()).drop(call.getString("key", ""));
        if ("kanbo-phone".equals(call.getString("key"))) TodayWidget.refresh(getContext());
        call.resolve();
    }
}
