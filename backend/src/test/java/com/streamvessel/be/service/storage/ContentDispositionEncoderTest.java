package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** What the encoder leaves verbatim, what it rescues, and what it refuses to claim it can. */
class ContentDispositionEncoderTest {

    private static final String CJK = "attachment; filename=\"\u65e5\u672c.mp4\"";
    private static final String CJK_ENCODED =
            "attachment; filename=\"__.mp4\"; filename*=UTF-8''%E6%97%A5%E6%9C%AC.mp4";

    @Test
    void aValueTheHeaderCarriesVerbatim_isLeftAlone() {
        assertThat(ContentDispositionEncoder.encode("attachment; filename=\"Gr\u00fc\u00dfe.mp4\""))
                .isEqualTo("attachment; filename=\"Gr\u00fc\u00dfe.mp4\"");
        assertThat(ContentDispositionEncoder.encode("attachment")).isEqualTo("attachment");
    }

    @Test
    void aCjkFilename_gainsTheRfc6266DualForm() {
        assertThat(ContentDispositionEncoder.encode(CJK)).isEqualTo(CJK_ENCODED);
    }

    @Test
    void anInlineDisposition_keepsItsType() {
        assertThat(ContentDispositionEncoder.encode("inline; filename=\"\u65e5\u672c.mp4\""))
                .isEqualTo("inline; filename=\"__.mp4\"; filename*=UTF-8''%E6%97%A5%E6%9C%AC.mp4");
    }

    /** The fallback's spelling is Spring's, so only its shape is pinned: printable ASCII with no quote
     *  or backslash to escape. The extended value, which a current client reads, keeps every
     *  character. */
    @Test
    void aMixedFilename_keepsEveryCharacterInTheExtendedValue() {
        assertThat(ContentDispositionEncoder.encode("attachment; filename=\"\u65e5\u00fc.mp4\""))
                .matches(
                        "attachment; filename=\"[\\x20\\x21\\x23-\\x5b\\x5d-\\x7e]+\\.mp4\"; filename\\*=UTF-8''%E6%97%A5%C3%BC\\.mp4");
    }

    @Test
    void aNameParameter_survivesTheRebuild() {
        assertThat(ContentDispositionEncoder.encode("form-data; name=\"field\"; filename=\"\u65e5.mp4\""))
                .isEqualTo("form-data; name=\"field\"; filename=\"_.mp4\"; filename*=UTF-8''%E6%97%A5.mp4");
    }

    @Test
    void encodingIsIdempotent() {
        assertThat(ContentDispositionEncoder.encode(CJK_ENCODED)).isEqualTo(CJK_ENCODED);
        assertThat(ContentDispositionEncoder.encode(ContentDispositionEncoder.encode(CJK)))
                .isEqualTo(CJK_ENCODED);
    }

    /** RFC 6266 rescues what Latin-1 cannot represent. A control character it can represent, and the
     *  fallback would carry it on unchanged, so the value is left as the user sent it. */
    @Test
    void aControlCharacterInTheFilename_isLeftAlone() {
        String c1 = "attachment; filename=\"a" + (char) 0x9f + "b.mp4\"";
        assertThat(ContentDispositionEncoder.encode(c1)).isEqualTo(c1);
    }

    @Test
    void aForeignExtendedValue_isLeftAlone() {
        String foreign = "attachment; filename*=UTF-8''%E6%97%A5%E6%9C%AC.mp4";
        assertThat(ContentDispositionEncoder.encode(foreign)).isEqualTo(foreign);
    }

    @Test
    void aValueItCannotParse_isLeftAlone() {
        String noEquals = "attachment; oops; filename=\"\u65e5\u672c.mp4\"";
        String bogusCharset = "attachment; filename=\"\u65e5\u672c.mp4\"; filename*=BOGUS''abc";

        assertThat(ContentDispositionEncoder.encode(noEquals)).isEqualTo(noEquals);
        assertThat(ContentDispositionEncoder.encode(bogusCharset)).isEqualTo(bogusCharset);
    }

    /** Spring parses these but cannot rebuild them faithfully: a lone surrogate has no UTF-8 form (the
     *  builder would write it as "?"), and an ideographic space is a type to the parser and blank to
     *  the builder. */
    @Test
    void aValueItCannotRebuild_isLeftAlone() {
        String loneSurrogate = "attachment; filename=\"a" + (char) 0xd83d + "b.mp4\"";
        String blankType = "\u3000; filename=\"\u65e5\u672c.mp4\"";

        assertThat(ContentDispositionEncoder.encode(loneSurrogate)).isEqualTo(loneSurrogate);
        assertThat(ContentDispositionEncoder.encode(blankType)).isEqualTo(blankType);
    }

    @Test
    void aNonLatin1OutsideTheFilename_isLeftAlone() {
        String noFilename = "form-data; name=\"\u65e5\"";
        String garbage = "just some garbage \u65e5";
        String latin1Filename = "form-data; name=\"\u65e5\u672c\"; filename=\"a.mp4\"";

        assertThat(ContentDispositionEncoder.encode(noFilename)).isEqualTo(noFilename);
        assertThat(ContentDispositionEncoder.encode(garbage)).isEqualTo(garbage);
        assertThat(ContentDispositionEncoder.encode(latin1Filename)).isEqualTo(latin1Filename);
    }

    @Test
    void extraParameters_areLostWhenTheFilenameIsRescued() {
        assertThat(ContentDispositionEncoder.encode("attachment; filename=\"\u65e5\u672c.mp4\"; size=123"))
                .isEqualTo(CJK_ENCODED);
    }

    @Test
    void nullMeansTheHeaderIsUnset_andStaysNull() {
        assertThat(ContentDispositionEncoder.encode(null)).isNull();
    }
}
