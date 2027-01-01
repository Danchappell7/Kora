package uk.co.kanbo.app;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONArray;

/**
 * Where a shared task can go (Places.java), asked afresh when Kanbo is open; and what's to be said about one that couldn't go where it was to.
 * Its page is src/lib/places.ts. The iPhone's is PlacesPlugin.swift.
 */
@CapacitorPlugin(name = "Places")
public class PlacesPlugin extends Plugin {

    @Override
    public void load() {
        Places.heardBy(this);
    }

    /** There's something to say. */
    void said() {
        notifyListeners("said", new JSObject());
    }

    @PluginMethod
    public void renew(PluginCall call) {
        String user = call.getString("user", ""), first = call.getString("first", "");
        // (not on the thread that every plug-in shares: Kanbo may take its time)
        new Thread(() -> call.resolve(new JSObject().put("kept", Places.renew(getContext(), user, first)))).start();
    }

    @PluginMethod
    public void said(PluginCall call) {
        JSONArray mine = Places.take(getContext(), call.getString("user", ""));
        JSArray all = new JSArray();
        for (int i = 0; i < mine.length(); i++) all.put(mine.optJSONObject(i));
        call.resolve(new JSObject().put("all", all));
    }
}
