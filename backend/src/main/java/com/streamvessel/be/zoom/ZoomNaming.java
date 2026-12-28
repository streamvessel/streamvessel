package com.streamvessel.be.zoom;

import com.streamvessel.be.recording.RecordingNames;
import com.streamvessel.be.zoom.api.ZoomFile;
import com.streamvessel.be.zoom.api.ZoomMeeting;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Names a meeting's folder and its files. The Explorer shows these names and the archive writes
 * them as keys, so this is the one implementation of both: a change here renames
 * every archived recording from then on.
 */
public final class ZoomNaming {

    /** The longest folder name, in code points. */
    public static final int MAX_FOLDER_NAME = 120;

    private static final DateTimeFormatter FOLDER_TIME = DateTimeFormatter.ofPattern("yyyy-MM-dd HH.mm", Locale.ROOT);
    private static final DateTimeFormatter FILE_TIME = DateTimeFormatter.ofPattern("HH.mm", Locale.ROOT);

    private static final Map<String, String> LABELS = Map.ofEntries(
            Map.entry("shared_screen_with_speaker_view", "Speaker view with shared screen"),
            Map.entry("shared_screen_with_gallery_view", "Gallery view with shared screen"),
            Map.entry("active_speaker", "Speaker view"),
            Map.entry("speaker_view", "Speaker view"),
            Map.entry("gallery_view", "Gallery view"),
            Map.entry("shared_screen", "Shared screen"),
            Map.entry("audio_only", "Audio"),
            Map.entry("audio_transcript", "Transcript"),
            Map.entry("chat_file", "Chat"),
            Map.entry("closed_caption", "Closed captions"),
            Map.entry("timeline", "Timeline"),
            Map.entry("poll", "Poll"));

    /** The extension a file type implies when Zoom sends no {@code file_extension}. */
    private static final Map<String, String> TYPE_EXTENSIONS = Map.of(
            "MP4", "mp4",
            "M4A", "m4a",
            "TRANSCRIPT", "vtt",
            "CC", "vtt",
            "CHAT", "txt",
            "TIMELINE", "json",
            "CSV", "csv",
            "SUMMARY", "json");

    /** Types for the extensions Zoom writes. */
    private static final Map<String, String> CONTENT_TYPES = Map.of(
            "mp4", "video/mp4",
            "m4a", "audio/mp4",
            "vtt", "text/vtt; charset=utf-8",
            "txt", "text/plain; charset=utf-8",
            "json", "application/json",
            "csv", "text/csv; charset=utf-8");

    private ZoomNaming() {}

    /** The content type an extension Zoom writes implies, or null for one this does not know. */
    public static String contentType(String extension) {
        return extension == null ? null : CONTENT_TYPES.get(extension.toLowerCase(Locale.ROOT));
    }

    /** {@code 2026-10-20 14.00 Weekly sync}: start in the user's zone, then the topic, sanitized. */
    public static String folderName(ZoomMeeting meeting, ZoneId zone) {
        String topic = meeting.topic() == null || meeting.topic().isBlank() ? "Meeting" : meeting.topic();
        String prefix = meeting.startTime() == null
                ? ""
                : FOLDER_TIME.format(meeting.startTime().atZone(zone)) + " ";
        return RecordingNames.sanitize(prefix + topic, MAX_FOLDER_NAME, "Meeting");
    }

    /** The label of a recording type, or the type humanized, or the file type. */
    public static String label(String recordingType, String fileType) {
        if (recordingType != null && !recordingType.isBlank()) {
            String known = LABELS.get(recordingType.toLowerCase(Locale.ROOT));
            if (known != null) {
                return known;
            }
            String humanized = recordingType.replace('_', ' ').trim();
            if (!humanized.isEmpty()) {
                return Character.toUpperCase(humanized.charAt(0)) + humanized.substring(1);
            }
        }
        return fileType == null || fileType.isBlank() ? "Recording" : fileType;
    }

    public static String extension(ZoomFile file) {
        if (file.fileExtension() != null && !file.fileExtension().isBlank()) {
            return file.fileExtension().toLowerCase(Locale.ROOT);
        }
        if (file.fileType() == null) {
            return null;
        }
        return TYPE_EXTENSIONS.getOrDefault(
                file.fileType().toUpperCase(Locale.ROOT), file.fileType().toLowerCase(Locale.ROOT));
    }

    /** The file's kind, for the archive's filter and the Explorer's icon. */
    public static String kind(ZoomFile file) {
        String type = file.fileType() == null ? "" : file.fileType().toUpperCase(Locale.ROOT);
        return switch (type) {
            case "MP4" -> "VIDEO";
            case "M4A" -> "AUDIO";
            case "TRANSCRIPT" -> "TRANSCRIPT";
            case "CHAT" -> "CHAT";
            case "CC" -> "CAPTIONS";
            case "TIMELINE" -> "TIMELINE";
            default -> "OTHER";
        };
    }

    /**
     * A name per file id, unique within the meeting. Files are taken in start order, so the names
     * are the same on every read. A name used more than once gets each file's own start time
     * ({@code Speaker view 14.32.mp4}); one still repeated after that gets {@code (2)}, {@code (3)}.
     */
    public static Map<String, String> fileNames(List<ZoomFile> files, ZoneId zone) {
        List<ZoomFile> ordered =
                new ArrayList<>(files.stream().filter(f -> f.id() != null).toList());
        ordered.sort(Comparator.comparing(ZoomFile::recordingStart, Comparator.nullsLast(Comparator.naturalOrder()))
                .thenComparing(ZoomFile::id));

        Map<String, String> bases = new LinkedHashMap<>();
        Map<String, Integer> uses = new HashMap<>();
        for (ZoomFile file : ordered) {
            String base = RecordingNames.sanitize(label(file.recordingType(), file.fileType()), 100, "Recording");
            bases.put(file.id(), base);
            uses.merge(base + "\u0000" + extension(file), 1, Integer::sum);
        }

        Map<String, String> names = new LinkedHashMap<>();
        Set<String> taken = new HashSet<>();
        for (ZoomFile file : ordered) {
            String base = bases.get(file.id());
            String ext = extension(file);
            if (uses.get(base + "\u0000" + ext) > 1 && file.recordingStart() != null) {
                base = base + " " + FILE_TIME.format(file.recordingStart().atZone(zone));
            }
            String name = withExtension(base, ext);
            for (int n = 2; !taken.add(name.toLowerCase(Locale.ROOT)); n++) {
                name = withExtension(base + " (" + n + ")", ext);
            }
            names.put(file.id(), name);
        }
        return names;
    }

    /** {@code <yyyy>/<MM>} of an instant in the user's zone. */
    public static String yearMonthPath(Instant start, ZoneId zone) {
        return DateTimeFormatter.ofPattern("yyyy/MM", Locale.ROOT).format(start.atZone(zone));
    }

    private static String withExtension(String base, String ext) {
        return ext == null || ext.isBlank() ? base : base + "." + ext;
    }
}
