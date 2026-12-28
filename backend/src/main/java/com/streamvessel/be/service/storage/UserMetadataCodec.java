package com.streamvessel.be.service.storage;

import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.Predicate;
import java.util.function.UnaryOperator;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Carries the user-metadata values a Latin-1 header cannot, as RFC 2047 encoded-words
 * ({@code =?UTF-8?B?<base64>?=}).
 */
public final class UserMetadataCodec {

    private static final String PREFIX = "=?UTF-8?B?";
    private static final String SUFFIX = "?=";
    private static final Pattern ENCODED_WORD =
            Pattern.compile(Pattern.quote(PREFIX) + "([A-Za-z0-9+/]*={0,2})" + Pattern.quote(SUFFIX));

    private UserMetadataCodec() {}

    public static Map<String, String> encode(Map<String, String> userMetadata) {
        return mapValues(userMetadata, UserMetadataCodec::encodeValue);
    }

    public static Map<String, String> decode(Map<String, String> userMetadata) {
        return mapValues(userMetadata, UserMetadataCodec::decodeValue);
    }

    /**
     * {@link #encode} for headers signed into a presigned URL: Latin-1 is encoded too, because the
     * uploader's client chooses the bytes of anything beyond ASCII and the signature covers only one
     * choice. {@link #decode} reads both forms back the same.
     */
    public static Map<String, String> encodeForSigning(Map<String, String> userMetadata) {
        return mapValues(userMetadata, value -> encodeUnless(value, HeaderValues::printableAscii));
    }

    public static String encodeValue(String value) {
        return encodeUnless(value, HeaderValues::survivesAHeader);
    }

    private static String encodeUnless(String value, Predicate<String> carried) {
        if (carried.test(value) && !ENCODED_WORD.matcher(value).matches()) {
            return value;
        }
        return PREFIX + Base64.getEncoder().encodeToString(value.getBytes(StandardCharsets.UTF_8)) + SUFFIX;
    }

    /** Bytes the value costs against S3's metadata ceiling, which applies to the stored form. */
    public static int encodedSize(String value) {
        return encodeValue(value).getBytes(StandardCharsets.UTF_8).length;
    }

    /** {@link #encodedSize} of the form {@link #encodeForSigning} sends. */
    public static int signedSize(String value) {
        return encodeUnless(value, HeaderValues::printableAscii).getBytes(StandardCharsets.UTF_8).length;
    }

    public static String decodeValue(String value) {
        Matcher encoded = ENCODED_WORD.matcher(value);
        if (!encoded.matches()) {
            return value;
        }
        try {
            return utf8Strict()
                    .decode(ByteBuffer.wrap(Base64.getDecoder().decode(encoded.group(1))))
                    .toString();
        } catch (IllegalArgumentException | CharacterCodingException notOurs) {
            return value;
        }
    }

    private static CharsetDecoder utf8Strict() {
        return StandardCharsets.UTF_8
                .newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT);
    }

    private static Map<String, String> mapValues(Map<String, String> values, UnaryOperator<String> mapping) {
        Map<String, String> mapped = new LinkedHashMap<>();
        values.forEach((key, value) -> mapped.put(key, mapping.apply(value)));
        return mapped;
    }
}
