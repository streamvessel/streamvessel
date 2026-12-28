package com.streamvessel.be.webhook.dto;

import com.streamvessel.be.service.share.ShareScope;

/** Request validation bounds, in one place so the contract doc can name them. */
public final class Limits {

    public static final int NAME_MAX = 100;
    public static final int BUCKET_MAX = 255;
    /** Checked again after folder normalization, which can add a slash (see {@link ShareScope}). */
    public static final int PREFIX_MAX = ShareScope.MAX_KEY_PREFIX_LENGTH;

    public static final int GLOB_MAX = 200;
    public static final int URL_MAX = 2048;
    /** {@code whsec_} and the base64 of 24 bytes, the shortest secret Standard Webhooks allows. */
    public static final int SECRET_MIN = 38;
    /** {@code whsec_} and the base64 of 64 bytes, the longest. */
    public static final int SECRET_MAX = 94;

    public static final int HEADER_NAME_MAX = 64;
    public static final int HEADER_VALUE_MAX = 1024;
    public static final int LINK_MINUTES_MIN = 5;
    public static final int LINK_MINUTES_MAX = 60;
    public static final int LINK_MINUTES_DEFAULT = 60;

    /** {@code targetUrl} must be https; the guard separately checks the address it resolves to. */
    static final String HTTPS_URL = "(?i)https://\\S+";

    /**
     * A Standard Webhooks secret: {@code whsec_} and the padded base64 of 24 to 64 bytes. One form
     * only, because the key is the decoded bytes: a secret in any other form would leave the sender
     * and a target to guess whether to decode it, and a wrong guess fails every signature.
     */
    // Anchored for the OpenAPI file's readers: a JSON Schema pattern matches anywhere in the value.
    // Full groups give 3n bytes, "xxx=" ends 3n+2 and "xx==" ends 3n+1: each bounded to 24..64.
    static final String SECRET_FORMAT = "^whsec_(?:(?:[A-Za-z0-9+/]{4}){8,21}"
            + "|(?:[A-Za-z0-9+/]{4}){8,20}[A-Za-z0-9+/]{3}="
            + "|(?:[A-Za-z0-9+/]{4}){8,21}[A-Za-z0-9+/]{2}==)$";

    /** What an HTTP client accepts in a header value: visible ASCII, space and tab. */
    static final String HEADER_VALUE = "[\\t\\x20-\\x7E]+";

    private Limits() {}

    /** 0 turns the download link off; otherwise 5 to 60 minutes. */
    static boolean linkMinutesAllowed(Integer minutes) {
        return minutes == null || minutes == 0 || (minutes >= LINK_MINUTES_MIN && minutes <= LINK_MINUTES_MAX);
    }
}
