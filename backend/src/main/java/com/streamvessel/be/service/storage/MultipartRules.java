package com.streamvessel.be.service.storage;

import java.util.HashSet;
import java.util.List;
import java.util.Optional;

/**
 * What a multipart upload's part numbers and manifest must satisfy. These answer rather than throw
 * because the write paths report a violation differently — REST as a 400, an MCP tool as text the
 * model reads — and a second copy of the rules would drift from this one.
 *
 * That difference is not cosmetic here. {@code McpStorageErrors} echoes a
 * {@code ResponseStatusException}'s reason only for a 404, so a rule enforced solely at the REST
 * layer reaches a model as "the request could not be completed" — a blank wall in front of a
 * duplicate part number, which is a mistake an agent makes by re-presigning a part and appending it
 * to its manifest twice.
 */
public final class MultipartRules {

    /** S3's highest part number, and so its ceiling on parts in one upload. */
    public static final int MAX_PART_NUMBER = 10_000;
    /** S3's floor for every part but the last. */
    public static final long MINIMUM_PART_BYTES = 5L * 1024 * 1024;
    /** S3's ceiling on one part. */
    public static final long MAXIMUM_PART_BYTES = 5L * 1024 * 1024 * 1024;

    private MultipartRules() {}

    /** The smallest part that fits {@code objectSize} in {@link #MAX_PART_NUMBER} parts, never below
     *  {@code preferred}. The caller checks it against its own path's ceiling. */
    public static long partSizeFor(long objectSize, long preferred) {
        return Math.max(preferred, Math.ceilDiv(objectSize, MAX_PART_NUMBER));
    }

    /** @param maxPerRequest how many the asking layer will sign at once */
    public static Optional<String> partNumberViolation(List<Integer> partNumbers, int maxPerRequest) {
        if (partNumbers == null || partNumbers.isEmpty()) {
            return Optional.of("partNumbers must not be empty");
        }
        if (partNumbers.size() > maxPerRequest) {
            return Optional.of("At most " + maxPerRequest + " part numbers per request");
        }
        return numbersViolation(partNumbers);
    }

    public static Optional<String> manifestViolation(List<MultipartPart> parts) {
        if (parts == null || parts.isEmpty()) {
            return Optional.of("parts must not be empty");
        }
        // Mirrors S3's own ceiling — a correctness guard, not a memory one: the whole list is
        // already deserialized by the time this runs.
        if (parts.size() > MAX_PART_NUMBER) {
            return Optional.of("At most " + MAX_PART_NUMBER + " parts per upload");
        }
        if (parts.stream()
                .anyMatch(part ->
                        part == null || part.eTag() == null || part.eTag().isBlank())) {
            return Optional.of("Every part needs an eTag");
        }
        return numbersViolation(parts.stream().map(MultipartPart::partNumber).toList());
    }

    public static Optional<String> uploadIdViolation(String uploadId) {
        return uploadId == null || uploadId.isBlank() ? Optional.of("uploadId must not be blank") : Optional.empty();
    }

    private static Optional<String> numbersViolation(List<Integer> partNumbers) {
        if (partNumbers.stream().anyMatch(n -> n == null || n < 1 || n > MAX_PART_NUMBER)) {
            return Optional.of("Part numbers must be between 1 and " + MAX_PART_NUMBER);
        }
        if (new HashSet<>(partNumbers).size() != partNumbers.size()) {
            return Optional.of("Duplicate part numbers");
        }
        return Optional.empty();
    }
}
