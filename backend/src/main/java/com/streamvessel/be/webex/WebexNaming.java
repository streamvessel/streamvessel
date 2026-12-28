package com.streamvessel.be.webex;

import com.streamvessel.be.recording.RecordingNames;
import com.streamvessel.be.webex.api.WebexRecording;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Names a Webex recording's folder and its files. The Explorer shows these names and the archive
 * writes them as keys, so this is the one implementation of both: a change here renames every
 * recording archived from then on.
 *
 * A Webex recording is one meeting's recording, with up to three files behind its temporary links:
 * the recording itself, its audio, its transcript. Their ids are fixed words, not Webex ids.
 */
public final class WebexNaming {

    public static final String VIDEO = "video";
    public static final String AUDIO = "audio";
    public static final String TRANSCRIPT = "transcript";

    public static final int MAX_FOLDER_NAME = 120;

    private static final DateTimeFormatter FOLDER_TIME = DateTimeFormatter.ofPattern("yyyy-MM-dd HH.mm", Locale.ROOT);

    private static final Map<String, String> CONTENT_TYPES = Map.of(
            "mp4", "video/mp4",
            "arf", "application/octet-stream",
            "mp3", "audio/mpeg",
            "vtt", "text/vtt; charset=utf-8");

    private WebexNaming() {}

    /** One of a recording's files, as the Explorer lists it and the archive copies it. */
    public record File(String id, String name, String extension, String kind, long size, String link) {}

    public static String contentType(String extension) {
        return extension == null ? null : CONTENT_TYPES.get(extension.toLowerCase(Locale.ROOT));
    }

    /** {@code 2026-10-20 14.00 Weekly sync}: start in the user's zone, then the topic, sanitized. */
    public static String folderName(WebexRecording recording, ZoneId zone) {
        String topic = recording.topic() == null || recording.topic().isBlank() ? "Recording" : recording.topic();
        Instant start = recording.start();
        String prefix = start == null ? "" : FOLDER_TIME.format(start.atZone(zone)) + " ";
        return RecordingNames.sanitize(prefix + topic, MAX_FOLDER_NAME, "Recording");
    }

    /** {@code <yyyy>/<MM>} of an instant in the user's zone. */
    public static String yearMonthPath(Instant start, ZoneId zone) {
        return DateTimeFormatter.ofPattern("yyyy/MM", Locale.ROOT).format(start.atZone(zone));
    }

    /**
     * The recording's files. From a listing, which has no links, only the recording itself, with its
     * listed size; from the details, each file Webex offers a link for. Audio and transcript sizes
     * are not listed (-1).
     */
    public static List<File> files(WebexRecording recording) {
        List<File> files = new ArrayList<>();
        boolean details =
                recording.videoLink() != null || recording.audioLink() != null || recording.transcriptLink() != null;
        String format = recording.format() == null || recording.format().isBlank()
                ? "mp4"
                : recording.format().toLowerCase(Locale.ROOT);
        if (!details || recording.videoLink() != null) {
            files.add(new File(
                    VIDEO, "Recording." + format, format, "VIDEO", recording.sizeBytes(), recording.videoLink()));
        }
        if (recording.audioLink() != null) {
            files.add(new File(AUDIO, "Audio.mp3", "mp3", "AUDIO", -1, recording.audioLink()));
        }
        if (recording.transcriptLink() != null) {
            files.add(new File(TRANSCRIPT, "Transcript.vtt", "vtt", "TRANSCRIPT", -1, recording.transcriptLink()));
        }
        return files;
    }

    public static File file(WebexRecording recording, String fileId) {
        return files(recording).stream()
                .filter(f -> f.id().equals(fileId))
                .findFirst()
                .orElse(null);
    }
}
