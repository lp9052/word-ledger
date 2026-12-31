package io.github.lp9052.wordledger;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** API keys, encrypted with a key that never leaves the phone's Keystore. Each is tied to the one host it may be sent to. */
final class Secrets {
    private static final String ALIAS = "word-ledger-secrets";
    private final SharedPreferences prefs;
    Secrets(Context c) { prefs = c.getSharedPreferences("secrets", Context.MODE_PRIVATE); }

    private static SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        SecretKey k = (SecretKey) ks.getKey(ALIAS, null);
        if (k != null) return k;
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        g.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return g.generateKey();
    }

    void set(String name, String value, String host) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key());
        c.updateAAD((name + "\n" + host).getBytes(StandardCharsets.UTF_8));
        byte[] out = c.doFinal(value.getBytes(StandardCharsets.UTF_8));
        prefs.edit().putString(name, Base64.encodeToString(c.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(out, Base64.NO_WRAP))
                .putString(name + ".host", host).apply();
    }

    boolean has(String name) { return prefs.contains(name); }
    void clear(String name) { prefs.edit().remove(name).remove(name + ".host").apply(); }

    /** Null when there is no such key, or when it belongs to another host. */
    String get(String name, String host) throws HostError {
        String v = prefs.getString(name, null), h = prefs.getString(name + ".host", "");
        if (v == null || !h.equals(host)) return null;
        try {
            String[] p = v.split(":");
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(p[0], Base64.NO_WRAP)));
            c.updateAAD((name + "\n" + h).getBytes(StandardCharsets.UTF_8));
            return new String(c.doFinal(Base64.decode(p[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
        } catch (Exception e) {
            throw new HostError("not_granted", "The saved key could not be read. Paste it again.");
        }
    }
}
