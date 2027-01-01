package com.streamvessel.be.service.comparison;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * A file's bytes read as UTF-8 text, with a leading byte order mark taken off and remembered.
 *
 * @param text the text without its byte order mark
 * @param bom  whether the bytes began with the UTF-8 byte order mark
 */
public record DecodedText(String text, boolean bom) {

    private static final byte[] UTF8_BOM = {(byte) 0xEF, (byte) 0xBB, (byte) 0xBF};

    /** Above this share of bytes that are not valid UTF-8, the bytes are not text. */
    private static final double MOST_INVALID = 0.10;

    /**
     * The bytes as text, or null when they are not UTF-8 text: a UTF-16 or UTF-32 byte order mark,
     * a NUL byte, or more than a tenth of the bytes outside valid UTF-8.
     */
    public static DecodedText of(byte[] bytes) {
        if (startsWith(bytes, (byte) 0xFF, (byte) 0xFE) || startsWith(bytes, (byte) 0xFE, (byte) 0xFF)) {
            return null;
        }
        boolean bom = startsWith(bytes, UTF8_BOM);
        byte[] body = bom ? Arrays.copyOfRange(bytes, UTF8_BOM.length, bytes.length) : bytes;
        for (byte value : body) {
            if (value == 0) {
                return null;
            }
        }
        if (body.length > 0 && invalidUtf8Bytes(body) > body.length * MOST_INVALID) {
            return null;
        }
        return new DecodedText(new String(body, StandardCharsets.UTF_8), bom);
    }

    private static boolean startsWith(byte[] bytes, byte... prefix) {
        if (bytes.length < prefix.length) {
            return false;
        }
        for (int index = 0; index < prefix.length; index++) {
            if (bytes[index] != prefix[index]) {
                return false;
            }
        }
        return true;
    }

    /** Bytes that start no valid UTF-8 sequence, or are cut short in one. */
    private static int invalidUtf8Bytes(byte[] bytes) {
        int invalid = 0;
        int index = 0;
        while (index < bytes.length) {
            int lead = bytes[index] & 0xFF;
            int continuation;
            if (lead < 0x80) {
                continuation = 0;
            } else if (lead >= 0xC2 && lead <= 0xDF) {
                continuation = 1;
            } else if (lead >= 0xE0 && lead <= 0xEF) {
                continuation = 2;
            } else if (lead >= 0xF0 && lead <= 0xF4) {
                continuation = 3;
            } else {
                invalid++;
                index++;
                continue;
            }
            int end = index + 1;
            while (end < bytes.length && end <= index + continuation && (bytes[end] & 0xC0) == 0x80) {
                end++;
            }
            if (end - index - 1 < continuation) {
                invalid += end - index;
            }
            index = end;
        }
        return invalid;
    }
}
