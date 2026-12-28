package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** What the codec leaves verbatim, what it encodes, and what it refuses to claim as its own. */
class UserMetadataCodecTest {

    @Test
    void aValueTheHeaderCarriesVerbatim_isLeftAlone() {
        assertThat(UserMetadataCodec.encodeValue("holiday video.mp4")).isEqualTo("holiday video.mp4");
        assertThat(UserMetadataCodec.encodeValue("Gr\u00fc\u00dfe.mp4")).isEqualTo("Gr\u00fc\u00dfe.mp4");
    }

    @Test
    void aValueAboveLatin1_isEncodedAndDecodesBack() {
        String value = "Gr\u00fc\u00dfe \u65e5\u672c.mp4";

        String encoded = UserMetadataCodec.encodeValue(value);

        assertThat(encoded).startsWith("=?UTF-8?B?").endsWith("?=");
        assertThat(UserMetadataCodec.decodeValue(encoded)).isEqualTo(value);
    }

    @Test
    void anEmoji_isEncodedAndDecodesBack() {
        String value = "party \ud83c\udf89.mp4";

        assertThat(UserMetadataCodec.encodeValue(value))
                .startsWith("=?UTF-8?B?")
                .endsWith("?=");
        assertThat(UserMetadataCodec.decodeValue(UserMetadataCodec.encodeValue(value)))
                .isEqualTo(value);
    }

    @Test
    void aC1ControlCharacter_isEncoded() {
        String value = "a" + (char) 0x9f + "b";

        assertThat(UserMetadataCodec.encodeValue(value))
                .startsWith("=?UTF-8?B?")
                .endsWith("?=");
        assertThat(UserMetadataCodec.decodeValue(UserMetadataCodec.encodeValue(value)))
                .isEqualTo(value);
    }

    /** A literal that happens to look encoded is encoded too: without that, reading it back would
     *  hand the user something they never typed. */
    @Test
    void aValueThatLooksEncoded_isEncodedItself() {
        String value = "=?UTF-8?B?R3LDvMOfZQ==?=";

        String encoded = UserMetadataCodec.encodeValue(value);

        assertThat(encoded).isNotEqualTo(value);
        assertThat(UserMetadataCodec.decodeValue(encoded)).isEqualTo(value);
    }

    @Test
    void aValueThisDidNotWrite_isDecodedToItself() {
        assertThat(UserMetadataCodec.decodeValue("Gr\u00fc\u00dfe.mp4")).isEqualTo("Gr\u00fc\u00dfe.mp4");
        assertThat(UserMetadataCodec.decodeValue("=?UTF-8?Q?Gr=FC=DFe?=")).isEqualTo("=?UTF-8?Q?Gr=FC=DFe?=");
        assertThat(UserMetadataCodec.decodeValue("=?UTF-8?B?not base64!?=")).isEqualTo("=?UTF-8?B?not base64!?=");
    }

    /** Well-formed base64 over bytes that are not UTF-8: not something this wrote, so the literal
     *  stands rather than becoming a string of replacement characters. */
    @Test
    void anEncodedWordCarryingNonUtf8Bytes_isDecodedToItself() {
        String value = "=?UTF-8?B?/w==?=";

        assertThat(UserMetadataCodec.decodeValue(value)).isEqualTo(value);
    }

    @Test
    void aMapIsEncodedAndDecodedEntryByEntry() {
        Map<String, String> values = new LinkedHashMap<>();
        values.put("original-name", "\u65e5\u672c.mp4");
        values.put("copied-from", "conn-a");

        Map<String, String> encoded = UserMetadataCodec.encode(values);

        assertThat(encoded).containsEntry("copied-from", "conn-a");
        assertThat(encoded.get("original-name")).startsWith("=?UTF-8?B?").endsWith("?=");
        assertThat(UserMetadataCodec.decode(encoded)).isEqualTo(values);
    }
}
