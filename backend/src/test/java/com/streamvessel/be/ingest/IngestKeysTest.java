package com.streamvessel.be.ingest;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;

class IngestKeysTest {

    private static final Instant NOW = Instant.parse("2026-10-20T12:00:00Z");

    @ParameterizedTest
    @ValueSource(strings = {"web-1", "ip-10-0-0-1.ec2.internal", "A_b.c-9", "..x", "x..", "a"})
    void acceptsInstanceNamesThatAreSafeKeySegments(String name) {
        assertThat(IngestKeys.isValidInstance(name)).isTrue();
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {".", "..", "a/b", "a b", "ü", "a%2Fb", "a\\b"})
    void refusesInstanceNamesThatCouldEscapeOrAddAKeyLevel(String name) {
        assertThat(IngestKeys.isValidInstance(name)).isFalse();
    }

    @Test
    void refusesAnInstanceNameLongerThan63() {
        assertThat(IngestKeys.isValidInstance("a".repeat(63))).isTrue();
        assertThat(IngestKeys.isValidInstance("a".repeat(64))).isFalse();
    }

    @Test
    void normalisesPrefixesToTheStoredSlashTerminatedForm() {
        assertThat(IngestKeys.normalizePrefix(null)).isEmpty();
        assertThat(IngestKeys.normalizePrefix("")).isEmpty();
        assertThat(IngestKeys.normalizePrefix("/")).isEmpty();
        assertThat(IngestKeys.normalizePrefix("logs")).isEqualTo("logs/");
        assertThat(IngestKeys.normalizePrefix("/logs/prod/")).isEqualTo("logs/prod/");
    }

    @ParameterizedTest
    @ValueSource(strings = {"logs//prod", "logs/../other", "./logs", "logs/ space", "logs/ü"})
    void refusesPrefixesWithEmptyDotOrUnsafeSegments(String prefix) {
        assertThat(IngestKeys.normalizePrefix(prefix)).isNull();
    }

    /** Refused rather than clamped: a clamped key would move with every retry and defeat the dedupe. */
    @Test
    void acceptsWindowsFromThirtyDaysBackToFiveMinutesAhead() {
        assertThat(IngestKeys.isAcceptableWindow(NOW.minusSeconds(60), NOW, NOW))
                .isTrue();
        assertThat(IngestKeys.isAcceptableWindow(NOW.minus(Duration.ofDays(30)), NOW, NOW))
                .isTrue();
        assertThat(IngestKeys.isAcceptableWindow(NOW, NOW.plus(Duration.ofMinutes(5)), NOW))
                .isTrue();

        assertThat(IngestKeys.isAcceptableWindow(NOW.minus(Duration.ofDays(31)), NOW, NOW))
                .isFalse();
        assertThat(IngestKeys.isAcceptableWindow(NOW, NOW.plus(Duration.ofMinutes(6)), NOW))
                .isFalse();
        assertThat(IngestKeys.isAcceptableWindow(NOW, NOW.minusSeconds(1), NOW)).isFalse();
    }

    /** The viewer's Logpush pattern: two levels under the agent folder, the window in the name. */
    @Test
    void buildsTheLogpushShapedKeyUnderTheAgentFolder() {
        LogAgent agent = new LogAgent();
        agent.setId(UUID.fromString("00000000-0000-0000-0000-0000000000aa"));
        agent.setPrefix("logs/");

        String key = IngestKeys.key(
                agent,
                "web-1",
                Instant.parse("2026-10-20T11:55:01Z"),
                Instant.parse("2026-10-20T12:00:00Z"),
                "deadbeef");

        assertThat(key)
                .isEqualTo("logs/00000000-0000-0000-0000-0000000000aa/web-1/20261020/"
                        + "20261020T115501Z_20261020T120000Z_deadbeef.log.gz");
    }
}
