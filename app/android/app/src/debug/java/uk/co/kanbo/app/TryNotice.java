package uk.co.kanbo.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import java.util.HashMap;
import java.util.Map;

/** A notice "comes in", on a test phone: the same data as Google would bring. Not in the app people get. */
public class TryNotice extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent said) {
        Map<String, String> data = new HashMap<>();
        Bundle all = said.getExtras();
        if (all != null) for (String one : all.keySet()) data.put(one, all.getString(one));
        Notices.show(context, data);
    }
}
