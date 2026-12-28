package com.streamvessel.be.util;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;

import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;

class Base64UrlTest {

    @Test
    void encodesUrlSafeWithoutPadding() {
        // 0xFB 0xF0 is "+/A=" in standard base64 — the exact characters this contract forbids.
        assertEquals("-_A", Base64Url.encode(new byte[] {(byte) 0xFB, (byte) 0xF0}));
    }

    @Test
    void roundTrips() {
        byte[] bytes = "any bytes, length not a multiple of three".getBytes(StandardCharsets.UTF_8);
        assertArrayEquals(bytes, Base64Url.decode(Base64Url.encode(bytes)));
    }
}
