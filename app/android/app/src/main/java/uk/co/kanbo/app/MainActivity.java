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
import java.util.Arrays;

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
        offer();
        // (an hour old: one that was taken a moment ago may still be on its way to its task)
        Context kanbo = getApplicationContext();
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

    /** What a long press on Kanbo's icon offers. Told to the phone from here: with a list in a file, it closes the app and starts it afresh for each. */
    private void offer() {
        try {
            getSystemService(ShortcutManager.class).setDynamicShortcuts(
                Arrays.asList(
                    page(0, "new", "/?new=1", R.string.offer_new, R.string.offer_new_long, R.mipmap.offer_new),
                    page(1, "scan", "/crm?scan=1", R.string.offer_scan, R.string.offer_scan_long, R.mipmap.offer_scan),
                    page(2, "inbox", "/inbox", R.string.offer_inbox, R.string.offer_inbox_long, R.mipmap.offer_inbox),
                    page(3, "search", "/search", R.string.offer_search, R.string.offer_search_long, R.mipmap.offer_search)
                )
            );
        } catch (RuntimeException notHere) {
            // a phone that has none of this: Kanbo opens all the same
        }
    }

    /** One of its pages, which gets there as a link does (arrive, in src/lib/native.ts). */
    private ShortcutInfo page(int place, String name, String path, int label, int longer, int icon) {
        return new ShortcutInfo.Builder(this, name)
            .setRank(place)
            .setShortLabel(getString(label))
            .setLongLabel(getString(longer))
            .setIcon(Icon.createWithResource(this, icon))
            .setIntent(new Intent(Intent.ACTION_VIEW, Uri.parse("https://www.kanbo.co.uk" + path), this, MainActivity.class))
            .build();
    }
}
