package uk.co.kanbo.app;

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
}
