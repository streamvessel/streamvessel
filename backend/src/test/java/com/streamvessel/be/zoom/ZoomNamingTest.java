package com.streamvessel.be.zoom;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.recording.RecordingNames;
import com.streamvessel.be.zoom.api.ZoomFile;
import com.streamvessel.be.zoom.api.ZoomMeeting;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** The names the Explorer shows and the archive writes; both read them from here. */
class ZoomNamingTest {

    private static final ZoneId BERLIN = ZoneId.of("Europe/Berlin");
    private static final Instant START = Instant.parse("2026-10-20T12:00:00Z");

    private static ZoomFile file(String id, String recordingType, String fileType, String ext, String start) {
        return new ZoomFile(
                id,
                fileType,
                ext,
                recordingType,
                10,
                start == null ? null : Instant.parse(start),
                null,
                "completed",
                null);
    }

    private static ZoomMeeting meeting(String topic, Instant start) {
        return new ZoomMeeting("u==", 1, topic, start, 30, "h", null, 10, List.of());
    }

    @Test
    void knownRecordingTypesGetTheirLabels() {
        assertThat(ZoomNaming.label("shared_screen_with_speaker_view", "MP4"))
                .isEqualTo("Speaker view with shared screen");
        assertThat(ZoomNaming.label("shared_screen_with_gallery_view", "MP4"))
                .isEqualTo("Gallery view with shared screen");
        assertThat(ZoomNaming.label("active_speaker", "MP4")).isEqualTo("Speaker view");
        assertThat(ZoomNaming.label("speaker_view", "MP4")).isEqualTo("Speaker view");
        assertThat(ZoomNaming.label("gallery_view", "MP4")).isEqualTo("Gallery view");
        assertThat(ZoomNaming.label("shared_screen", "MP4")).isEqualTo("Shared screen");
        assertThat(ZoomNaming.label("audio_only", "M4A")).isEqualTo("Audio");
        assertThat(ZoomNaming.label("audio_transcript", "TRANSCRIPT")).isEqualTo("Transcript");
        assertThat(ZoomNaming.label("chat_file", "CHAT")).isEqualTo("Chat");
        assertThat(ZoomNaming.label("closed_caption", "CC")).isEqualTo("Closed captions");
        assertThat(ZoomNaming.label("timeline", "TIMELINE")).isEqualTo("Timeline");
        assertThat(ZoomNaming.label("poll", "CSV")).isEqualTo("Poll");
    }

    @Test
    void anUnknownTypeIsHumanizedAndNoTypeFallsBackToTheFileType() {
        assertThat(ZoomNaming.label("audio_interpretation", "M4A")).isEqualTo("Audio interpretation");
        assertThat(ZoomNaming.label(null, "SUMMARY")).isEqualTo("SUMMARY");
        assertThat(ZoomNaming.label("", null)).isEqualTo("Recording");
    }

    @Test
    void theExtensionIsZoomsLowercasedOrImpliedByTheFileType() {
        assertThat(ZoomNaming.extension(file("a", "audio_only", "M4A", "M4A", null)))
                .isEqualTo("m4a");
        assertThat(ZoomNaming.extension(file("a", "audio_transcript", "TRANSCRIPT", null, null)))
                .isEqualTo("vtt");
        assertThat(ZoomNaming.extension(file("a", "chat_file", "CHAT", null, null)))
                .isEqualTo("txt");
    }

    @Test
    void kindsFollowTheFileType() {
        assertThat(ZoomNaming.kind(file("a", null, "MP4", "MP4", null))).isEqualTo("VIDEO");
        assertThat(ZoomNaming.kind(file("a", null, "M4A", "M4A", null))).isEqualTo("AUDIO");
        assertThat(ZoomNaming.kind(file("a", null, "TRANSCRIPT", "VTT", null))).isEqualTo("TRANSCRIPT");
        assertThat(ZoomNaming.kind(file("a", null, "CHAT", "TXT", null))).isEqualTo("CHAT");
        assertThat(ZoomNaming.kind(file("a", null, "CC", "VTT", null))).isEqualTo("CAPTIONS");
        assertThat(ZoomNaming.kind(file("a", null, "TIMELINE", "JSON", null))).isEqualTo("TIMELINE");
        assertThat(ZoomNaming.kind(file("a", null, "SUMMARY", "JSON", null))).isEqualTo("OTHER");
    }

    @Test
    void aMeetingFolderIsItsLocalStartAndTopic() {
        assertThat(ZoomNaming.folderName(meeting("Weekly sync", START), BERLIN))
                .isEqualTo("2026-10-20 14.00 Weekly sync");
        assertThat(ZoomNaming.folderName(meeting("Weekly sync", START), ZoneOffset.UTC))
                .isEqualTo("2026-10-20 12.00 Weekly sync");
    }

    @Test
    void aFolderNameHasNoSlashNoControlCharactersAndAtMost120CodePoints() {
        String name = ZoomNaming.folderName(meeting("Q3/Q4 \t review\u0000 ...", START), ZoneOffset.UTC);
        assertThat(name).isEqualTo("2026-10-20 12.00 Q3-Q4 review");

        String longName = ZoomNaming.folderName(meeting("x".repeat(300), START), ZoneOffset.UTC);
        assertThat(longName.codePointCount(0, longName.length())).isEqualTo(ZoomNaming.MAX_FOLDER_NAME);

        assertThat(ZoomNaming.folderName(meeting(null, START), ZoneOffset.UTC)).isEqualTo("2026-10-20 12.00 Meeting");
    }

    @Test
    void anUnknownTimeZoneIsUtc() {
        assertThat(RecordingNames.zone("Mars/Olympus")).isEqualTo(ZoneOffset.UTC);
        assertThat(RecordingNames.zone(null)).isEqualTo(ZoneOffset.UTC);
        assertThat(RecordingNames.zone("America/New_York")).isEqualTo(ZoneId.of("America/New_York"));
    }

    @Test
    void namesAreUniqueWithinAMeeting() {
        List<ZoomFile> files = List.of(
                file("b", "shared_screen_with_speaker_view", "MP4", "MP4", "2026-10-20T12:40:00Z"),
                file("a", "shared_screen_with_speaker_view", "MP4", "MP4", "2026-10-20T12:00:00Z"),
                file("c", "audio_only", "M4A", "M4A", "2026-10-20T12:00:00Z"),
                file("d", "chat_file", "CHAT", "TXT", "2026-10-20T12:00:00Z"));

        Map<String, String> names = ZoomNaming.fileNames(files, BERLIN);

        assertThat(names)
                .containsEntry("a", "Speaker view with shared screen 14.00.mp4")
                .containsEntry("b", "Speaker view with shared screen 14.40.mp4")
                .containsEntry("c", "Audio.m4a")
                .containsEntry("d", "Chat.txt");
    }

    @Test
    void namesStillAlikeAfterTheTimeGetANumber() {
        List<ZoomFile> files = List.of(
                file("a", "gallery_view", "MP4", "MP4", "2026-10-20T12:00:00Z"),
                file("b", "gallery_view", "MP4", "MP4", "2026-10-20T12:00:00Z"),
                file("c", "gallery_view", "MP4", "MP4", "2026-10-20T12:00:00Z"));

        Map<String, String> names = ZoomNaming.fileNames(files, ZoneOffset.UTC);

        assertThat(names.values())
                .containsExactly("Gallery view 12.00.mp4", "Gallery view 12.00 (2).mp4", "Gallery view 12.00 (3).mp4");
    }

    @Test
    void theSameFilesGetTheSameNamesWhateverOrderZoomSendsThem() {
        List<ZoomFile> files = List.of(
                file("a", "speaker_view", "MP4", "MP4", "2026-10-20T12:00:00Z"),
                file("b", "speaker_view", "MP4", "MP4", "2026-10-20T12:30:00Z"));

        assertThat(ZoomNaming.fileNames(files, ZoneOffset.UTC))
                .isEqualTo(ZoomNaming.fileNames(List.of(files.get(1), files.get(0)), ZoneOffset.UTC));
    }

    @Test
    void theYearMonthPathIsInTheUsersZone() {
        Instant lateOnTheLastDay = Instant.parse("2026-10-31T23:30:00Z");
        assertThat(ZoomNaming.yearMonthPath(lateOnTheLastDay, ZoneOffset.UTC)).isEqualTo("2026/10");
        assertThat(ZoomNaming.yearMonthPath(lateOnTheLastDay, BERLIN)).isEqualTo("2026/11");
    }
}
