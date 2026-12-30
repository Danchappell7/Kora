package uk.co.kanbo.app;

import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(KanboPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        hold(getResources().getConfiguration());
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
}
