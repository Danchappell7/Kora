package uk.co.kanbo.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** What's kept on this phone, and only this one: the sign-in, and the phone's own key. Locked with a key the phone never gives away. */
final class Kept {

    private static final String KEYS = "AndroidKeyStore", LOCK = "AES/GCM/NoPadding";
    private final SharedPreferences shelf;

    Kept(Context context) {
        shelf = context.getSharedPreferences("kept", Context.MODE_PRIVATE);
    }

    /** Made on this phone, by its own chip where it has one, and never leaves it. */
    private static SecretKey key() throws Exception {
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

    void put(String name, String value) throws Exception {
        Cipher lock = Cipher.getInstance(LOCK);
        lock.init(Cipher.ENCRYPT_MODE, key());
        byte[] start = lock.getIV(), hidden = lock.doFinal(value.getBytes(StandardCharsets.UTF_8));
        byte[] both = Arrays.copyOf(start, start.length + hidden.length);
        System.arraycopy(hidden, 0, both, start.length, hidden.length);
        shelf.edit().putString(name, Base64.encodeToString(both, Base64.NO_WRAP)).commit();
    }

    /** null: nothing is kept under that name. */
    String get(String name) {
        String hidden = shelf.getString(name, null);
        if (hidden == null) return null;
        try {
            byte[] both = Base64.decode(hidden, Base64.NO_WRAP);
            Cipher lock = Cipher.getInstance(LOCK);
            lock.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, both, 0, 12));
            return new String(lock.doFinal(both, 12, both.length - 12), StandardCharsets.UTF_8);
        } catch (Exception lost) {
            // the phone has lost its key (it happens after some resets): as if nothing was kept, and the person signs in again
            drop(name);
            return null;
        }
    }

    void drop(String name) {
        shelf.edit().remove(name).commit();
    }
}
