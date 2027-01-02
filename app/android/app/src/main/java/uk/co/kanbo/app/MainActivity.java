package uk.co.kanbo.app;

import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.content.res.Configuration;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebSettings;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

public class MainActivity extends BridgeActivity {

    private static final int MOST_ZOOM = 130;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(KanboPlugin.class);
        registerPlugin(BroughtPlugin.class);
        registerPlugin(Cards.class);
        registerPlugin(PlacesPlugin.class);
        registerPlugin(RingPlugin.class);
        registerPlugin(MeetingPlugin.class);
        // opened again from the phone's list of apps, after the phone had closed it: Android repeats what it was opened with the first time,
        // and a new task asked for this morning would open once more
        if (savedInstanceState != null || (getIntent().getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) setIntent(new Intent(this, MainActivity.class));
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // words follow the size set in the phone, up to here: twice as big, as some phones go, pushes half of a row out of sight
        WebSettings words = getBridge().getWebView().getSettings();
        if (words.getTextZoom() > MOST_ZOOM) words.setTextZoom(MOST_ZOOM);
        hold(getResources().getConfiguration());
        Context kanbo = getApplicationContext();
        new Thread(() -> offer(kanbo, null)).start();
        // (an hour old: one that was taken a moment ago may still be on its way to its task)
        new Thread(() -> KanboPlugin.photos(kanbo, System.currentTimeMillis() - 3_600_000)).start();
    }

    /** What was changed here is on the Home Screen as soon as somebody sees it. */
    @Override
    public void onStop() {
        super.onStop();
        TodayWidget.refresh(this);
    }

    @Override
    public void onConfigurationChanged(Configuration now) {
        super.onConfigurationChanged(now);
        hold(now);
    }

    /** A phone stays upright; a tablet, or a phone that has been unfolded, turns. */
    private void hold(Configuration now) {
        setRequestedOrientation(now.smallestScreenWidthDp < 600 ? ActivityInfo.SCREEN_ORIENTATION_PORTRAIT : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
    }

    /**
     * What a long press on Kanbo's icon offers. Told to the phone from here: with a list in a file, it closes the app and starts it afresh for each.
     * "Scan a card" leads into the CRM, which not every team has: it's among them once the page has said so (KanboPlugin.scan), and with
     * `scan` null it stays as it was: the phone itself keeps the list while Kanbo is closed. One that somebody has put on their Home Screen can't be
     * taken back from there: pressed, it says why it does nothing. Never on the thread that draws. False: the phone didn't take it.
     */
    static synchronized boolean offer(Context kanbo, Boolean scan) {
        try {
            ShortcutManager phone = kanbo.getSystemService(ShortcutManager.class);
            boolean card = scan != null && scan;
            if (scan == null) for (ShortcutInfo one : phone.getDynamicShortcuts()) if ("scan".equals(one.getId())) card = true;
            List<ShortcutInfo> all = new ArrayList<>();
            all.add(page(kanbo, 0, "new", "/?new=1", R.string.offer_new, R.string.offer_new_long, R.mipmap.offer_new));
            if (card) all.add(page(kanbo, 1, "scan", "/crm?scan=1", R.string.offer_scan, R.string.offer_scan_long, R.mipmap.offer_scan));
            all.add(page(kanbo, 2, "inbox", "/inbox", R.string.offer_inbox, R.string.offer_inbox_long, R.mipmap.offer_inbox));
            all.add(page(kanbo, 3, "search", "/search", R.string.offer_search, R.string.offer_search_long, R.mipmap.offer_search));
            List<String> its = Collections.singletonList("scan");
            if (card) phone.enableShortcuts(its);
            else phone.disableShortcuts(its, kanbo.getString(R.string.offer_scan_gone));
            return phone.setDynamicShortcuts(all);
        } catch (RuntimeException notHere) {
            // a phone that has none of this: Kanbo opens all the same
            return false;
        }
    }

    /** One of its pages, which gets there as a link does (arrive, in src/lib/native.ts). */
    private static ShortcutInfo page(Context kanbo, int place, String name, String path, int label, int longer, int icon) {
        return new ShortcutInfo.Builder(kanbo, name)
            .setRank(place)
            .setShortLabel(kanbo.getString(label))
            .setLongLabel(kanbo.getString(longer))
            .setIcon(Icon.createWithResource(kanbo, icon))
            .setIntent(new Intent(Intent.ACTION_VIEW, Uri.parse("https://www.kanbo.co.uk" + path), kanbo, MainActivity.class))
            .build();
    }
}
