package com.streamvessel.be.ee.provider.rustfs.pickup;

import com.streamvessel.be.util.Base64Url;
import java.nio.charset.StandardCharsets;

/** Session tokens shaped as RustFS's console issues them, with a signature RustFS never made. */
public final class TestRustFsSessionTokens {

    private TestRustFsSessionTokens() {}

    /** A JWT with these claims: the user ({@code parent}), {@code exp}, and an inline policy when narrowed. */
    public static String withClaims(String claims) {
        return Base64Url.encode("{\"alg\":\"HS512\"}".getBytes(StandardCharsets.UTF_8)) + "."
                + Base64Url.encode(claims.getBytes(StandardCharsets.UTF_8)) + ".c2lnbmF0dXJlLW5ldmVyLWxvZ2dlZA";
    }
}
