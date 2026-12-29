package com.streamvessel.be.service.storage;

import java.nio.charset.StandardCharsets;
import org.springframework.http.ContentDisposition;

/**
 * Carries the {@code Content-Disposition} filenames a Latin-1 header cannot, as the RFC 6266 dual
 * form: a {@code filename} fallback beside {@code filename*=UTF-8''...}. Write-only; nothing decodes
 * it on the way back.
 */
public final class ContentDispositionEncoder {

    private ContentDispositionEncoder() {}

    /**
     * The value to put on the wire, unchanged unless its filename needs rescuing. A {@code null}
     * means the header is not being set, and stays unset.
     */
    static String encode(String value) {
        return encode(value, false);
    }

    /**
     * {@link #encode} for a header signed into a presigned URL, which rescues a filename beyond ASCII
     * too, Latin-1 included: the uploader chooses the bytes of such a header, and the signature
     * covers only one choice.
     */
    public static String encodeForSigning(String value) {
        return encode(value, true);
    }

    private static String encode(String value, boolean signed) {
        if (value == null || (signed ? HeaderValues.printableAscii(value) : HeaderValues.survivesAHeader(value))) {
            return value;
        }
        try {
            ContentDisposition parsed = ContentDisposition.parse(value);
            String filename = parsed.getFilename();
            if (filename == null
                    || (signed ? HeaderValues.printableAscii(filename) : HeaderValues.latin1CanCarry(filename))
                    || !HeaderValues.utf8CanCarry(filename)) {
                return value;
            }
            return ContentDisposition.builder(parsed.getType())
                    .name(parsed.getName())
                    .filename(filename, StandardCharsets.UTF_8)
                    .build()
                    .toString();
        } catch (RuntimeException noRescueAvailable) {
            return value;
        }
    }
}
