package com.streamvessel.be.security;

/**
 * Guards the post-login redirect target, which starts life as a client-supplied
 * {@code redirect_uri} request parameter and would otherwise be an open redirect: an attacker
 * could hand a victim a login link that, after a genuine authentication on our domain, bounces
 * them to a site of the attacker's choosing.
 *
 * <p>Only same-origin relative paths are allowed. The cases worth naming are the ones that
 * <em>look</em> relative but are not: {@code //evil.example} is protocol-relative, and browsers
 * normalise {@code '\'} to {@code '/'}, so {@code /\evil.example} escapes the origin too.
 */
public final class SafeRedirect {

    private SafeRedirect() {}

    static boolean isSafe(String target) {
        if (target == null || target.isBlank()) {
            return false;
        }
        if (!target.startsWith("/") || target.startsWith("//")) {
            return false;
        }
        if (target.indexOf('\\') >= 0) {
            return false;
        }
        // CR/LF in a redirect target would let it forge response headers.
        return target.chars().noneMatch(c -> c < 0x20 || c == 0x7f);
    }

    /** A rejected target is attacker-controlled, so neutralise control chars before logging it. */
    public static String forLog(String target) {
        if (target == null) {
            return "null";
        }
        String cleaned = target.replaceAll("\\p{Cntrl}", "?");
        return cleaned.length() > 120 ? cleaned.substring(0, 120) + "..." : cleaned;
    }
}
