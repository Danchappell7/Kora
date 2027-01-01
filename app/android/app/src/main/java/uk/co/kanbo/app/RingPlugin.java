package uk.co.kanbo.app;

import android.net.Uri;
import android.webkit.WebView;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** The end of a focus block (Ring.java), for Kanbo's page, which says when it is (src/lib/ring.ts). The iPhone's is RingPlugin.swift. */
@CapacitorPlugin(name = "Ring")
public class RingPlugin extends Plugin {

    private static RingPlugin shown;

    @Override
    protected void handleOnStart() {
        shown = this;
    }

    @Override
    protected void handleOnStop() {
        if (shown == this) shown = null;
    }

    @Override
    protected void handleOnDestroy() {
        handleOnStop();
    }

    /** Is somebody looking at Kanbo? Not in the CRM, which has no timer to say it. (Asked where the page lives: on the thread that draws.) */
    static boolean inFront() {
        WebView web = shown == null ? null : shown.getBridge().getWebView();
        if (web == null || web.getUrl() == null) return false;
        String path = Uri.parse(web.getUrl()).getPath();
        return path == null || !(path.equals("/crm") || path.startsWith("/crm/"));
    }

    /** What ends from now on, instead of what was set before. Answers whether the phone will say so, and which end it told of last. */
    @PluginMethod
    public void set(PluginCall call) {
        boolean on = Ring.allowed(getContext());
        call.resolve(new JSObject().put("on", on).put("said", Ring.set(getContext(), on ? call.getArray("steps") : null)));
    }

    /** Paused, stopped, done or signed out. */
    @PluginMethod
    public void clear(PluginCall call) {
        call.resolve(new JSObject().put("on", Ring.allowed(getContext())).put("said", Ring.set(getContext(), null)));
    }
}
