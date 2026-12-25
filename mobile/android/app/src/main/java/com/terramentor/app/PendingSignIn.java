package com.terramentor.app;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Base64;

/**
 * One sign-in on its way through the browser. The verifier is the secret half (RFC 7636): the site
 * sees its hash first and the verifier itself only when the code is claimed. The state ties the
 * answer to this request.
 */
final class PendingSignIn {

    static final long LIFE_MS = 30 * 60 * 1000;

    final String state;
    private final String verifier;
    private final long started;
    private boolean used;

    private PendingSignIn(String verifier, String state, long started) {
        this.verifier = verifier;
        this.state = state;
        this.started = started;
    }

    static PendingSignIn start(SecureRandom random, long now) {
        return new PendingSignIn(secret(random), secret(random), now);
    }

    private static String secret(SecureRandom random) {
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        return base64(bytes);
    }

    String challenge() {
        try {
            return base64(MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    boolean alive(long now) {
        long age = now - started;
        return !used && age >= 0 && age <= LIFE_MS;
    }

    /**
     * The verifier, once, for the answer that carries this request's state; null otherwise. A wrong
     * state changes nothing: any app on the phone could send one and would end a real sign-in.
     */
    String take(String answeredState, long now) {
        if (!alive(now) || answeredState == null) return null;
        boolean same = MessageDigest.isEqual(state.getBytes(StandardCharsets.UTF_8), answeredState.getBytes(StandardCharsets.UTF_8));
        if (!same) return null;
        used = true;
        return verifier;
    }

    String write() {
        return verifier + "\n" + state + "\n" + started;
    }

    /** Null when the text is not one {@link #write} made. */
    static PendingSignIn read(String text) {
        String[] parts = text == null ? new String[0] : text.split("\n", -1);
        if (parts.length != 3 || !isSecret(parts[0]) || !isSecret(parts[1]) || !parts[2].matches("[0-9]{1,15}")) return null;
        return new PendingSignIn(parts[0], parts[1], Long.parseLong(parts[2]));
    }

    private static boolean isSecret(String text) {
        return text.matches("[A-Za-z0-9_-]{43}");
    }

    private static String base64(byte[] bytes) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }
}
