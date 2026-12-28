package com.streamvessel.be.service.storage.changes;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.service.storage.changes.ChangeDetector.Seen;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;

class SeenCodecTest {

    private static final Instant T0 = Instant.parse("2026-11-05T12:00:00Z");

    @Test
    void packAndUnpackRoundTrip() {
        List<Seen> seen = List.of(
                new Seen(Long.MIN_VALUE, T0),
                new Seen(-1, Instant.EPOCH),
                new Seen(Long.MAX_VALUE, T0.minusSeconds(300)));

        byte[] packed = SeenCodec.pack(seen);

        assertThat(packed).hasSize(3 * SeenCodec.ENTRY_BYTES);
        assertThat(SeenCodec.unpack(packed)).isEqualTo(seen);
    }

    @Test
    void emptyOrNullUnpacksToNothing() {
        assertThat(SeenCodec.pack(List.of())).isEmpty();
        assertThat(SeenCodec.unpack(new byte[0])).isEmpty();
        assertThat(SeenCodec.unpack(null)).isEmpty();
    }

    @Test
    void malformedBytesAreRefused() {
        assertThatThrownBy(() -> SeenCodec.unpack(new byte[15])).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> SeenCodec.unpack(new byte[17])).isInstanceOf(IllegalArgumentException.class);
    }
}
