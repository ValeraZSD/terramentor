package com.terramentor.app;

import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;

/**
 * A list of a build as it comes from the site (mobile/tools/publish.mjs): a signature in base64 on
 * the first line, then the list. Nothing of the list is read before its signature is right.
 */
final class SignedList {

    /** The bytes one of the keys signed. */
    static byte[] open(byte[] whole, List<PublicKey> keys) throws BuildList.Refused {
        int end = 0;
        while (end < whole.length && whole[end] != '\n') end++;
        if (end == whole.length) throw new BuildList.Refused("no signature");
        byte[] list = Arrays.copyOfRange(whole, end + 1, whole.length);
        try {
            byte[] signature = Base64.getDecoder().decode(Arrays.copyOf(whole, end));
            for (PublicKey key : keys) {
                if (isSignedBy(key, list, signature)) return list;
            }
        } catch (IllegalArgumentException e) {
            throw new BuildList.Refused("no signature");
        }
        throw new BuildList.Refused("not signed by a key of this app");
    }

    private static boolean isSignedBy(PublicKey key, byte[] list, byte[] signature) {
        try {
            Signature check = Signature.getInstance("SHA256withECDSA");
            check.initVerify(key);
            check.update(list);
            return check.verify(signature);
        } catch (GeneralSecurityException e) {
            return false;
        }
    }

    /** @param text the keys of the build file (app/build.gradle), each in base64, with a space between them */
    static List<PublicKey> keys(String text) {
        List<PublicKey> keys = new ArrayList<>();
        try {
            for (String key : text.split(" ")) {
                if (!key.isEmpty()) keys.add(KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(Base64.getDecoder().decode(key))));
            }
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("BUILD_KEYS", e);
        }
        return keys;
    }

    private SignedList() {}
}
