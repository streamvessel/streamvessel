package com.streamvessel.be.webex;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.webex.api.WebexRecording;
import java.time.Instant;
import java.time.ZoneId;
import org.junit.jupiter.api.Test;

class WebexNamingTest {

    private static WebexRecording recording(String topic, String video, String audio, String transcript) {
        return new WebexRecording(
                "r1",
                "m1",
                topic,
                Instant.parse("2026-10-20T12:05:00Z"),
                Instant.parse("2026-10-20T12:00:00Z"),
                "ann@corp.test",
                "MP4",
                1800,
                42,
                "available",
                video,
                audio,
                transcript,
                null);
    }

    @Test
    void theFolderStartsWithTheRecordedTimeInTheHostsZone() {
        assertThat(WebexNaming.folderName(recording("Weekly / sync", null, null, null), ZoneId.of("Europe/Berlin")))
                .isEqualTo("2026-10-20 14.00 Weekly - sync");
        assertThat(WebexNaming.folderName(recording(" ", null, null, null), ZoneId.of("UTC")))
                .isEqualTo("2026-10-20 12.00 Recording");
    }

    @Test
    void aListingOffersTheRecordingAloneAndTheDetailsEveryLinkedFile() {
        assertThat(WebexNaming.files(recording("t", null, null, null)))
                .singleElement()
                .satisfies(f -> {
                    assertThat(f.id()).isEqualTo(WebexNaming.VIDEO);
                    assertThat(f.name()).isEqualTo("Recording.mp4");
                    assertThat(f.size()).isEqualTo(42);
                });
        assertThat(WebexNaming.files(recording("t", "https://v", "https://a", "https://t")))
                .extracting(WebexNaming.File::name)
                .containsExactly("Recording.mp4", "Audio.mp3", "Transcript.vtt");
        assertThat(WebexNaming.files(recording("t", null, null, "https://t")))
                .extracting(WebexNaming.File::id)
                .containsExactly(WebexNaming.TRANSCRIPT);
    }
}
