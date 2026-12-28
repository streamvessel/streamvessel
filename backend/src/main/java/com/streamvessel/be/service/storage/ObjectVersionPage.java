package com.streamvessel.be.service.storage;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * One page of versions and delete markers, in timeline order, and the two markers that ask for the
 * next page. Both markers null means this was the last page.
 */
public record ObjectVersionPage(
        List<ObjectVersion> versions, List<String> commonPrefixes, String nextKeyMarker, String nextVersionIdMarker) {

    /**
     * Within one key: the latest entry first, then newest first. The SDK splits the provider's one
     * ordered list into versions and markers, and the dates are to the second, so a marker and a
     * version from the same second cannot be told apart. Such a marker goes above the version, the
     * order a delete followed by an upload produces. Entries of one kind keep the provider's order.
     */
    private static final Comparator<ObjectVersion> TIMELINE = Comparator.comparing(ObjectVersion::latest)
            .reversed()
            .thenComparing(ObjectVersionPage::secondOf, Comparator.nullsLast(Comparator.reverseOrder()))
            .thenComparing(ObjectVersion::deleteMarker, Comparator.reverseOrder());

    /** S3 lists keys in the binary order of their UTF-8 bytes. */
    private static final Comparator<String> S3_KEY_ORDER =
            Comparator.comparing(key -> key.getBytes(StandardCharsets.UTF_8), Arrays::compareUnsigned);

    /**
     * Versions and delete markers, which the provider hands back as two lists, merged into one
     * timeline per key, with keys in S3's order.
     */
    public static List<ObjectVersion> timeline(List<ObjectVersion> versions, List<ObjectVersion> deleteMarkers) {
        Map<String, List<ObjectVersion>> byKey = new LinkedHashMap<>();
        for (ObjectVersion entry : versions) {
            byKey.computeIfAbsent(entry.key(), key -> new ArrayList<>()).add(entry);
        }
        for (ObjectVersion entry : deleteMarkers) {
            byKey.computeIfAbsent(entry.key(), key -> new ArrayList<>()).add(entry);
        }
        List<String> keys = new ArrayList<>(byKey.keySet());
        keys.sort(S3_KEY_ORDER);
        List<ObjectVersion> merged = new ArrayList<>();
        for (String key : keys) {
            List<ObjectVersion> entries = byKey.get(key);
            entries.sort(TIMELINE);
            merged.addAll(entries);
        }
        return merged;
    }

    /**
     * This page narrowed to exactly {@code key}. A listing by prefix {@code a.txt} also holds
     * {@code a.txt.bak}; such a key sorts after {@code a.txt}, so meeting one means the history of
     * {@code key} is complete and there is no next page.
     */
    public ObjectVersionPage onlyKey(String key) {
        List<ObjectVersion> own =
                versions.stream().filter(entry -> key.equals(entry.key())).toList();
        boolean passedTheKey = versions.stream().anyMatch(entry -> !key.equals(entry.key()))
                || (nextKeyMarker != null && !key.equals(nextKeyMarker));
        return passedTheKey
                ? new ObjectVersionPage(own, List.of(), null, null)
                : new ObjectVersionPage(own, List.of(), nextKeyMarker, nextVersionIdMarker);
    }

    private static Instant secondOf(ObjectVersion entry) {
        return entry.lastModified() == null ? null : entry.lastModified().truncatedTo(ChronoUnit.SECONDS);
    }
}
