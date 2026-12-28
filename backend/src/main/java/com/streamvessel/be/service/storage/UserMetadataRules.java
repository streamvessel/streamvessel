package com.streamvessel.be.service.storage;

import com.streamvessel.be.util.HttpTokens;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.ToIntFunction;
import java.util.regex.Pattern;

/**
 * What a user-metadata map must satisfy to be storable. Every entry becomes an
 * {@code x-amz-meta-<key>} request header, so a key has to be a header token; a value only has to be
 * free of control characters, since {@link UserMetadataCodec} carries whatever a header cannot.
 * These answer rather than throw because the write paths report a violation differently — REST as a
 * 400, an MCP tool as text the model reads — and a second copy of the rules would drift from this
 * one. Each answers the first violation, phrased to follow "Invalid user metadata: ", or empty.
 */
public final class UserMetadataRules {

    /** S3's user-metadata ceiling: the bytes of every key plus every value. */
    public static final int MAX_BYTES = 2048;
    /** RFC 7230 token — what a metadata key may contain. */
    private static final Pattern KEY = Pattern.compile(HttpTokens.TOKEN);

    private UserMetadataRules() {}

    /** For metadata the server sends itself. */
    public static Optional<String> firstViolation(Map<String, String> userMetadata) {
        return firstViolation(
                userMetadata,
                UserMetadataCodec::encodedSize,
                "it exceeds the " + MAX_BYTES + "-byte limit S3 applies to user metadata");
    }

    /** For metadata signed into a presigned PUT, where Latin-1 is base64-wrapped too. */
    public static Optional<String> firstViolationWhenSigned(Map<String, String> userMetadata) {
        return firstViolation(
                userMetadata,
                UserMetadataCodec::signedSize,
                "it exceeds S3's " + MAX_BYTES + "-byte limit once signed, since a link base64-encodes "
                        + "any value beyond plain ASCII and that grows it by about a third");
    }

    private static Optional<String> firstViolation(
            Map<String, String> userMetadata, ToIntFunction<String> size, String overCeiling) {
        Set<String> names = new HashSet<>();
        int bytes = 0;
        for (Map.Entry<String, String> entry : userMetadata.entrySet()) {
            String key = entry.getKey();
            String value = entry.getValue();
            if (key == null || !KEY.matcher(key).matches()) {
                return Optional.of("'" + key + "' is not a valid metadata name");
            }
            // S3 lower-cases names, so two keys differing only in case collide and one value is lost.
            if (!names.add(key.toLowerCase(Locale.ROOT))) {
                return Optional.of("'" + key + "' repeats an earlier name apart from case");
            }
            if (value == null || !isStorable(value)) {
                return Optional.of("the value of '" + key + "' contains a control character or an unpaired surrogate");
            }
            // No encoding costs fewer bytes than chars, so an oversized value is refused unencoded.
            if (bytes + key.length() + value.length() > MAX_BYTES) {
                return Optional.of(overCeiling);
            }
            // A key is ASCII by the pattern above, so its char count is its byte count.
            bytes += key.length() + size.applyAsInt(value);
            if (bytes > MAX_BYTES) {
                return Optional.of(overCeiling);
            }
        }
        return Optional.empty();
    }

    /** Control characters are refused rather than encoded: a value carrying one is a mistake. An
     *  unpaired surrogate is refused because no encoding carries it — UTF-8 turns it into a `?`. */
    private static boolean isStorable(String value) {
        return value.codePoints()
                .noneMatch(c ->
                        Character.isISOControl(c) || (c >= Character.MIN_SURROGATE && c <= Character.MAX_SURROGATE));
    }
}
