package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.Test;

class ContentHeaderRulesTest {

    @Test
    void acceptsWhatAHeaderCarriesAndNothingAtAll() {
        ObjectAttributes plain = new ObjectAttributes(
                "text/plain; charset=utf-8", "gzip", "en-US", "max-age=60", "attachment", Map.of());

        assertThat(ContentHeaderRules.firstViolationWhenSigned(ObjectAttributes.NONE))
                .isEmpty();
        assertThat(ContentHeaderRules.firstViolationWhenSigned(plain)).isEmpty();
        assertThat(ContentHeaderRules.firstViolation(plain)).isEmpty();
    }

    /** A CRLF would split the header; refused rather than left to the SDK. */
    @Test
    void refusesAControlCharacterInATokenHeader() {
        ObjectAttributes split =
                new ObjectAttributes("text/plain\r\nx-amz-acl: public-read", null, null, null, null, null);

        assertThat(ContentHeaderRules.firstViolation(split))
                .hasValue("contentType contains a character an HTTP header cannot carry");
    }

    /** Latin-1 goes out intact on a direct write, but a signed one leaves the bytes to the uploader. */
    @Test
    void holdsASignedHeaderToAscii() {
        ObjectAttributes latin1 = new ObjectAttributes(null, null, null, "max-age=60; caf\u00e9", null, null);

        assertThat(ContentHeaderRules.firstViolation(latin1)).isEmpty();
        assertThat(ContentHeaderRules.firstViolationWhenSigned(latin1))
                .hasValue("cacheControl contains a character an HTTP header cannot carry");
    }

    /** The encoder rescues a filename, Latin-1 too when signed, so only what it cannot rescue is refused. */
    @Test
    void judgesADispositionAsTheEncoderWillSendIt() {
        assertThat(ContentHeaderRules.firstViolationWhenSigned(
                        disposition("attachment; filename=\"\u043e\u0442\u0447\u0451\u0442.pdf\"")))
                .isEmpty();
        assertThat(ContentHeaderRules.firstViolationWhenSigned(disposition("attachment; filename=\"caf\u00e9.pdf\"")))
                .isEmpty();
        assertThat(ContentHeaderRules.firstViolation(disposition("attachment; name=\u65e5\u672c")))
                .hasValue("contentDisposition cannot be carried by an HTTP header");
        assertThat(ContentHeaderRules.firstViolation(disposition("attachment\n")))
                .hasValue("contentDisposition cannot be carried by an HTTP header");
    }

    /** Left out and blank are one state, so neither path signs or sends an empty header. */
    @Test
    void aBlankHeaderIsLeftUnset() {
        ObjectAttributes blank = new ObjectAttributes("", " ", null, "\t", "", null);

        assertThat(blank).isEqualTo(ObjectAttributes.NONE);
    }

    private static ObjectAttributes disposition(String value) {
        return new ObjectAttributes(null, null, null, null, value, null);
    }
}
