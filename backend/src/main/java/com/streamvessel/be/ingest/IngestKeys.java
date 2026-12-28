package com.streamvessel.be.ingest;

import com.streamvessel.be.util.KeyPrefixes;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.regex.Pattern;

/**
 * The server-chosen object key:
 * {@code <prefix><agentId>/<instance>/YYYYMMDD/<start>Z_<end>Z_<tag>.log.gz}. The log viewer's
 * Logpush pattern, which reads each file's window from its name. Do not add a level: "View logs" on
 * the agent folder reads exactly two levels down.
 */
public final class IngestKeys {

    private static final Duration MAX_PAST = Duration.ofDays(30);
    private static final Duration MAX_FUTURE = Duration.ofMinutes(5);

    private static final Pattern INSTANCE = Pattern.compile("[A-Za-z0-9._-]{1,63}");
    private static final Pattern PREFIX_SEGMENT = Pattern.compile("[A-Za-z0-9._!()*'-]{1,255}");
    private static final Pattern EDGE_SLASHES = Pattern.compile("^/+|/+$");
    private static final int MAX_PREFIX_LENGTH = 512;
    private static final DateTimeFormatter DAY =
            DateTimeFormatter.ofPattern("yyyyMMdd").withZone(ZoneOffset.UTC);
    private static final DateTimeFormatter STAMP =
            DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss").withZone(ZoneOffset.UTC);

    private IngestKeys() {}

    /** Validated before it becomes a key segment — never trimmed or rewritten into something valid. */
    public static boolean isValidInstance(String instance) {
        return instance != null
                && INSTANCE.matcher(instance).matches()
                && !instance.equals(".")
                && !instance.equals("..");
    }

    /**
     * The folder an agent writes under, in stored form: {@code ""} for the bucket root, otherwise
     * slash-terminated. Null when the input could not be a safe prefix — empty or dot segments, or
     * characters outside S3's safe set.
     */
    public static String normalizePrefix(String raw) {
        if (raw == null) {
            return "";
        }
        String trimmed = EDGE_SLASHES.matcher(raw.strip()).replaceAll("");
        if (trimmed.isEmpty()) {
            return "";
        }
        if (trimmed.length() > MAX_PREFIX_LENGTH) {
            return null;
        }
        for (String segment : trimmed.split("/", -1)) {
            if (!PREFIX_SEGMENT.matcher(segment).matches() || segment.equals(".") || segment.equals("..")) {
                return null;
            }
        }
        return KeyPrefixes.toFolderPrefix(trimmed);
    }

    /**
     * Whether a batch's window can name a file: start no older than 30 days and end no later than
     * 5 minutes ahead of server time. Refused rather than clamped, so the key a batch maps to never
     * depends on when it is retried — a moving key would defeat the If-None-Match dedupe and file a
     * retried batch twice under a window that is not its own.
     */
    public static boolean isAcceptableWindow(Instant start, Instant end, Instant now) {
        return !start.isAfter(end) && !start.isBefore(now.minus(MAX_PAST)) && !end.isAfter(now.plus(MAX_FUTURE));
    }

    /**
     * @param start the batch's own start, checked by {@link #isAcceptableWindow}
     * @param end   the batch's own end, not before {@code start}
     * @param tag   eight lowercase hex characters: the checksum's head, or a slot's random id
     */
    public static String key(LogAgent agent, String instance, Instant start, Instant end, String tag) {
        return agent.folder()
                + instance + "/"
                + DAY.format(start) + "/"
                + STAMP.format(start) + "Z_" + STAMP.format(end) + "Z_" + tag + ".log.gz";
    }
}
