package com.terramentor.app;

import android.webkit.CookieManager;

/**
 * The site's session, kept where the web view reads it and nowhere else. HttpOnly, so no script of
 * the page can.
 */
final class SessionCookie {

    private static final String SITE = "https://" + BuildConfig.TM_HOST + "/";

    /** The value, or null: signed out, or the phone's web view cannot be asked now. */
    static String read(String name) {
        String all = name == null ? null : headerFor(SITE);
        if (all == null) return null;
        for (String part : all.split(";")) {
            String pair = part.strip();
            if (pair.startsWith(name + "=")) return pair.substring(name.length() + 1);
        }
        return null;
    }

    /** What a browser would send to this address. */
    static String headerFor(String url) {
        try {
            return CookieManager.getInstance().getCookie(url);
        } catch (RuntimeException e) {
            // There is no web view while the system replaces it.
            return null;
        }
    }

    static boolean write(String name, String value, long maxAge) {
        if (!name.matches("[A-Za-z0-9_-]{1,64}") || !value.matches("[!#-+\\--:<-\\[\\]-~]{1,4096}") || maxAge <= 0) return false;
        CookieManager cookies = CookieManager.getInstance();
        cookies.setCookie(SITE, name + "=" + value + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" + maxAge);
        cookies.flush();
        return value.equals(read(name));
    }

    static void clear(String name) {
        if (name == null) return;
        CookieManager cookies = CookieManager.getInstance();
        cookies.setCookie(SITE, name + "=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0");
        cookies.flush();
    }

    private SessionCookie() {}
}
