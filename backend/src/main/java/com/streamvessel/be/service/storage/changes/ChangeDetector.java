package com.streamvessel.be.service.storage.changes;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.util.Sha256;
import java.nio.ByteBuffer;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * Decides which files under a prefix are new since the last check.
 *
 * The caller stores a floor and the fingerprints of files at or above it. A file is new if its
 * time is at or above the floor (or there is no floor) and its fingerprint is unknown. The
 * fingerprint covers key, time and size, so a replaced file is new again.
 *
 * The floor trails the newest sent file by {@link #OVERLAP}, because a multipart upload is stamped
 * when it starts, not when it completes. An upload stamped earlier than that is missed.
 *
 * File times later than {@code now} count as {@code now} when moving the floor, so a provider whose
 * clock runs fast cannot push the floor past real uploads.
 *
 * Only candidates are kept in memory, never the whole listing: the API has a 128 MB heap. One
 * instance serves one check and is not thread-safe.
 */
public final class ChangeDetector {

    /** How far the floor trails the newest sent file. */
    public static final Duration OVERLAP = Duration.ofMinutes(15);

    /** Soft limit on remembered entries. */
    public static final int MAX_SEEN = 500;

    /** A remembered file. */
    public record Seen(long fingerprint, Instant lastModified) {}

    /**
     * The outcome of a check, to store for the next one.
     *
     * @param newFiles oldest first, then by key; empty for a baseline
     * @param floor    null until the folder has had a file
     * @param seen     newest first
     */
    public record Result(List<S3ObjectBrief> newFiles, Instant floor, List<Seen> seen) {}

    private static final Comparator<Seen> NEWEST_FIRST =
            Comparator.comparing(Seen::lastModified).reversed().thenComparingLong(Seen::fingerprint);

    private static final Comparator<S3ObjectBrief> OLDEST_FIRST =
            Comparator.comparing(S3ObjectBrief::getLastModified).thenComparing(S3ObjectBrief::getKey);

    private final boolean baseline;
    private final Instant floor;
    private final Instant now;

    /** Remembered entries plus this check's candidates, by fingerprint. */
    private final Map<Long, Seen> seen = new HashMap<>();

    private final List<S3ObjectBrief> newFiles = new ArrayList<>();

    /** The newest candidate's time, at most {@code now}. */
    private Instant newest;

    private ChangeDetector(boolean baseline, Instant floor, Collection<Seen> remembered, Instant now) {
        this.baseline = baseline;
        this.now = Objects.requireNonNull(now, "now");
        // A floor stored by a check whose clock ran ahead.
        this.floor = floor == null ? null : clamp(floor);
        for (Seen s : remembered) {
            seen.putIfAbsent(s.fingerprint(), s);
        }
    }

    /**
     * A first check, with no stored state. It reports nothing. An empty folder leaves no floor, so
     * its first file counts on the next check.
     */
    public static ChangeDetector baseline(Instant now) {
        return new ChangeDetector(true, null, List.of(), now);
    }

    /**
     * A later check, from the stored state.
     *
     * @param floor null if the folder has had no files yet
     */
    public static ChangeDetector start(Instant floor, Collection<Seen> seen, Instant now) {
        return new ChangeDetector(false, floor, seen, now);
    }

    /** Takes one page of the listing. */
    public void accept(List<S3ObjectBrief> page) {
        for (S3ObjectBrief object : page) {
            if (isFile(object)) {
                consider(object);
            }
        }
        if (baseline && newest != null) {
            Instant keepFrom = newest.minus(OVERLAP);
            seen.values().removeIf(s -> s.lastModified().isBefore(keepFrom));
        }
    }

    /** The files to report and the state to store. Call after the last page. */
    public Result result() {
        Instant nextFloor = max(floor, newest == null ? null : newest.minus(OVERLAP));
        newFiles.sort(OLDEST_FIRST);
        return capped(List.copyOf(newFiles), nextFloor, seen.values());
    }

    /**
     * A later check keeps files at or above the floor. A baseline keeps files within the overlap of
     * the newest so far.
     */
    private void consider(S3ObjectBrief object) {
        Instant lastModified = object.getLastModified().toInstant();
        Instant keepFrom = floor;
        if (baseline) {
            keepFrom = newest == null ? null : newest.minus(OVERLAP);
        }
        if (keepFrom != null && lastModified.isBefore(keepFrom)) {
            return;
        }
        long fingerprint = fingerprint(object.getKey(), object.getLastModified().getTime(), size(object));
        if (seen.putIfAbsent(fingerprint, new Seen(fingerprint, lastModified)) != null) {
            return;
        }
        newest = max(newest, clamp(lastModified));
        if (!baseline) {
            newFiles.add(object);
        }
    }

    /**
     * Drops entries below the floor. Past {@link #MAX_SEEN}, keeps entries at or above the MAX_SEEN-th
     * newest time (at most {@code now}) and raises the floor to it. Ties are kept, so with a fast
     * provider clock this can keep a whole folder.
     */
    private Result capped(List<S3ObjectBrief> newFiles, Instant floor, Collection<Seen> seen) {
        List<Seen> kept = seen.stream()
                .filter(s -> floor == null || !s.lastModified().isBefore(floor))
                .sorted(NEWEST_FIRST)
                .toList();
        if (kept.size() > MAX_SEEN) {
            Instant cutoff = clamp(kept.get(MAX_SEEN - 1).lastModified());
            kept = kept.stream().filter(s -> !s.lastModified().isBefore(cutoff)).toList();
            return new Result(newFiles, max(floor, cutoff), kept);
        }
        return new Result(newFiles, floor, kept);
    }

    private Instant clamp(Instant time) {
        return time.isAfter(now) ? now : time;
    }

    /** Folder markers and objects without a time are not files. */
    private static boolean isFile(S3ObjectBrief object) {
        if (object.getLastModified() == null) {
            return false;
        }
        return !(size(object) == 0 && object.getKey().endsWith("/"));
    }

    private static long size(S3ObjectBrief object) {
        return object.getSize() == null ? 0 : object.getSize();
    }

    /** First 8 bytes (big-endian) of SHA-256 over key, epoch millis and size, joined by NUL. */
    public static long fingerprint(String key, long lastModifiedMillis, long size) {
        return ByteBuffer.wrap(Sha256.bytes(key + '\0' + lastModifiedMillis + '\0' + size))
                .getLong();
    }

    private static Instant max(Instant a, Instant b) {
        if (a == null) {
            return b;
        }
        if (b == null) {
            return a;
        }
        return a.isAfter(b) ? a : b;
    }
}
