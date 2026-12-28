package com.streamvessel.be.service.storage;

import java.nio.charset.StandardCharsets;

/** What an HTTP header can carry, for the two encoders that have to work around it. */
final class HeaderValues {

    private HeaderValues() {}

    /** The C1 band is numerically inside Latin-1 but does not survive a header, so it is excluded. */
    static boolean survivesAHeader(String value) {
        return value.chars().allMatch(c -> (c >= 0x20 && c < 0x7f) || (c >= 0xa0 && c <= 0xff));
    }

    /**
     * The stricter test for a header signed into a presigned URL: the uploader's client chooses the
     * bytes of anything beyond ASCII, and a byte the signature did not cover fails it.
     */
    static boolean printableAscii(String value) {
        return value.chars().allMatch(c -> c >= 0x20 && c < 0x7f);
    }

    /**
     * Whether a Latin-1 header can represent every character, which is a weaker question than
     * {@link #survivesAHeader}: a control character is representable and still arrives mangled.
     * Only what this rejects has an RFC 6266 form to be rescued into.
     */
    static boolean latin1CanCarry(String value) {
        return value.chars().allMatch(c -> c <= 0xff);
    }

    /** Whether UTF-8 can represent the value: false for a lone surrogate, which it would write as "?". */
    static boolean utf8CanCarry(String value) {
        return StandardCharsets.UTF_8.newEncoder().canEncode(value);
    }
}
