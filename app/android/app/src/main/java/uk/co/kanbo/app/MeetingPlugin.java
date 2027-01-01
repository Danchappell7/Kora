package uk.co.kanbo.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** The phone's word before a meeting (Meeting.java), for Kanbo's page, which plans them (src/lib/beforeMeeting.ts). The iPhone's is MeetingPlugin.swift. */
@CapacitorPlugin(name = "Meeting")
public class MeetingPlugin extends Plugin {

    /** The ones to tell of from now on, instead of what was set before. Answers whether the phone will. */
    @PluginMethod
    public void set(PluginCall call) {
        boolean on = Meeting.allowed(getContext());
        Meeting.set(getContext(), on ? call.getArray("steps") : null);
        call.resolve(new JSObject().put("on", on));
    }

    /** Nobody wants it, the calendar has gone, or they've signed out. */
    @PluginMethod
    public void clear(PluginCall call) {
        Meeting.set(getContext(), null);
        call.resolve();
    }

    /** What the phone does with them, for the row in Kanbo's settings. on: they're shown (it has a switch for each kind). exact: Kanbo may be on time. Nobody is asked. */
    @PluginMethod
    public void may(PluginCall call) {
        call.resolve(new JSObject().put("on", Meeting.allowed(getContext())).put("exact", Meeting.exact(getContext())));
    }

    /** Pressed there: the phone's own page where they allow Kanbo to be on time ("Alarms & reminders"). Meeting is told when they do. */
    @PluginMethod
    public void exact(PluginCall call) {
        if (Build.VERSION.SDK_INT < 31) {
            call.reject("There's no such page before Android 12");
            return;
        }
        try {
            getActivity().startActivity(new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.fromParts("package", getContext().getPackageName(), null)));
            call.resolve();
        } catch (ActivityNotFoundException none) {
            call.reject("This phone has no such page");
        }
    }
}
