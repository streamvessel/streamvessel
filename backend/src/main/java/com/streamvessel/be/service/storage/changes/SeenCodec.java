package com.streamvessel.be.service.storage.changes;

import com.streamvessel.be.service.storage.changes.ChangeDetector.Seen;
import java.nio.ByteBuffer;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Stores remembered entries in a {@code bytea} column: per entry, the fingerprint then the epoch
 * millis, both big-endian longs.
 */
public final class SeenCodec {

    public static final int ENTRY_BYTES = 2 * Long.BYTES;

    private SeenCodec() {}

    public static byte[] pack(List<Seen> seen) {
        ByteBuffer buffer = ByteBuffer.allocate(seen.size() * ENTRY_BYTES);
        for (Seen s : seen) {
            buffer.putLong(s.fingerprint()).putLong(s.lastModified().toEpochMilli());
        }
        return buffer.array();
    }

    /**
     * Decodes what {@link #pack} wrote. Null decodes to an empty list.
     *
     * @throws IllegalArgumentException if the length is not a multiple of {@link #ENTRY_BYTES}
     */
    public static List<Seen> unpack(byte[] packed) {
        if (packed == null) {
            return List.of();
        }
        if (packed.length % ENTRY_BYTES != 0) {
            throw new IllegalArgumentException(
                    "Packed seen entries must be a multiple of " + ENTRY_BYTES + " bytes, got " + packed.length);
        }
        ByteBuffer buffer = ByteBuffer.wrap(packed);
        List<Seen> seen = new ArrayList<>(packed.length / ENTRY_BYTES);
        while (buffer.hasRemaining()) {
            seen.add(new Seen(buffer.getLong(), Instant.ofEpochMilli(buffer.getLong())));
        }
        return Collections.unmodifiableList(seen);
    }
}
