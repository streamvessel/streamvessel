package com.streamvessel.be.service.storage;

import java.util.Optional;
import java.util.function.Predicate;
import java.util.function.UnaryOperator;

/**
 * What the content headers of an {@link ObjectAttributes} must satisfy to be sent at all. A value no
 * header can carry would otherwise fail inside the SDK, or be signed into a link no client can use,
 * instead of being refused in words. A disposition is judged as {@link ContentDispositionEncoder}
 * will send it, since the encoder rescues most filenames but not every value. Answers rather than
 * throws, for the reason {@link UserMetadataRules} gives. Each answer is phrased to follow
 * "Invalid content headers: ".
 */
public final class ContentHeaderRules {

    private ContentHeaderRules() {}

    /** For headers sent on a write: whatever a header carries intact, Latin-1 included. */
    public static Optional<String> firstViolation(ObjectAttributes attributes) {
        return firstViolation(attributes, HeaderValues::survivesAHeader, ContentDispositionEncoder::encode);
    }

    /**
     * For headers signed into a presigned URL: printable ASCII only, because the uploader's client
     * picks the bytes of anything else and the signature covers only one choice.
     */
    public static Optional<String> firstViolationWhenSigned(ObjectAttributes attributes) {
        return firstViolation(attributes, HeaderValues::printableAscii, ContentDispositionEncoder::encodeForSigning);
    }

    private static Optional<String> firstViolation(
            ObjectAttributes attributes, Predicate<String> carried, UnaryOperator<String> encoder) {
        return check("contentType", attributes.contentType(), carried)
                .or(() -> check("contentEncoding", attributes.contentEncoding(), carried))
                .or(() -> check("contentLanguage", attributes.contentLanguage(), carried))
                .or(() -> check("cacheControl", attributes.cacheControl(), carried))
                .or(() -> checkDisposition(attributes.contentDisposition(), carried, encoder));
    }

    private static Optional<String> check(String name, String value, Predicate<String> carried) {
        return value == null || carried.test(value)
                ? Optional.empty()
                : Optional.of(name + " contains a character an HTTP header cannot carry");
    }

    private static Optional<String> checkDisposition(
            String value, Predicate<String> carried, UnaryOperator<String> encoder) {
        if (value == null) {
            return Optional.empty();
        }
        boolean sendable = value.chars().noneMatch(Character::isISOControl) && carried.test(encoder.apply(value));
        return sendable ? Optional.empty() : Optional.of("contentDisposition cannot be carried by an HTTP header");
    }
}
