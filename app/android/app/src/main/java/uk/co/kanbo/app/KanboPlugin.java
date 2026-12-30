package uk.co.kanbo.app;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.activity.result.ActivityResultLauncher;
import androidx.appcompat.app.AppCompatDelegate;
import androidx.browser.auth.AuthTabIntent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** What Kanbo asks of an Android phone that Capacitor's own plugins don't do. The page's side is src/lib/native.ts, the iPhone's is KanboPlugin.swift. */
@CapacitorPlugin(name = "Kanbo")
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

    /* ---------------- kept on this phone, and only this one ---------------- */

    private static final String KEYS = "AndroidKeyStore", LOCK = "AES/GCM/NoPadding";

    private SharedPreferences shelf() {
        return getContext().getSharedPreferences("kept", Context.MODE_PRIVATE);
    }

    /** Made on this phone, by its own chip where it has one, and never leaves it. */
    private SecretKey key() throws Exception {
        KeyStore keys = KeyStore.getInstance(KEYS);
        keys.load(null);
        SecretKey key = (SecretKey) keys.getKey("kept", null);
        if (key != null) return key;
        KeyGenerator maker = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYS);
        maker.init(
            new KeyGenParameterSpec.Builder("kept", KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        );
        return maker.generateKey();
    }

    @PluginMethod
    public void keep(PluginCall call) {
        try {
            Cipher lock = Cipher.getInstance(LOCK);
            lock.init(Cipher.ENCRYPT_MODE, key());
            byte[] start = lock.getIV(), hidden = lock.doFinal(call.getString("value", "").getBytes(StandardCharsets.UTF_8));
            byte[] both = Arrays.copyOf(start, start.length + hidden.length);
            System.arraycopy(hidden, 0, both, start.length, hidden.length);
            shelf().edit().putString(call.getString("key", ""), Base64.encodeToString(both, Base64.NO_WRAP)).commit();
            call.resolve();
        } catch (Exception e) {
            call.reject("The phone couldn't keep it", e);
        }
    }

    @PluginMethod
    public void kept(PluginCall call) {
        JSObject answer = new JSObject();
        String key = call.getString("key", ""), hidden = shelf().getString(key, null);
        if (hidden != null) {
            try {
                byte[] both = Base64.decode(hidden, Base64.NO_WRAP);
                Cipher lock = Cipher.getInstance(LOCK);
                lock.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, both, 0, 12));
                answer.put("value", new String(lock.doFinal(both, 12, both.length - 12), StandardCharsets.UTF_8));
            } catch (Exception lost) {
                // the phone has lost its key (it happens after some resets): as if nothing was kept, and the person signs in again
                shelf().edit().remove(key).commit();
            }
        }
        call.resolve(answer);
    }

    @PluginMethod
    public void forget(PluginCall call) {
        shelf().edit().remove(call.getString("key", "")).commit();
        call.resolve();
    }
}
