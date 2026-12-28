package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.service.storage.ObjectAttributes;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.sync.RequestBody;

/** That the gateway encodes what a header would destroy, and what happens when it does not. */
class UserMetadataEncodingIT extends AbstractMiniStackGatewayIT {

    private static final String BUCKET = "user-metadata-encoding-bucket";
    private static final String NAME = "original-name";
    private static final String CJK = "\u65e5\u672c.mp4";

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
    }

    /** Written through the SDK directly, below the gateway: the corruption the encoding prevents. */
    @Test
    void aValueAHeaderCannotCarry_writtenVerbatim_isSilentlyCorrupted() {
        String key = "encoding/verbatim.bin";
        String c1 = "a" + (char) 0x9f + "b";
        adminS3()
                .putObject(
                        b -> b.bucket(BUCKET).key(key).metadata(Map.of(NAME, CJK, "c1", c1)),
                        RequestBody.fromBytes(new byte[] {1, 2, 3}));

        Map<String, String> stored = gateway().getObjectMetadata(BUCKET, key).userMetadata();

        assertThat(stored.get(NAME))
                .as("the entry survived, so this is corruption rather than the backend dropping it")
                .isNotNull()
                .isNotEqualTo(CJK);
        assertThat(stored.get("c1"))
                .as("the C1 band is inside Latin-1 numerically, and still does not survive")
                .isNotNull()
                .isNotEqualTo(c1);
    }

    @Test
    void aValueAboveLatin1_roundTripsThroughTheCreateCall() throws Exception {
        assertThat(createThenRead("cjk.bin", CJK)).isEqualTo(CJK);
    }

    /** The editor's path. It reads a decoded value and sends the same one back, which is what makes
     *  leaving this endpoint unvalidated safe. */
    @Test
    void aValueAboveLatin1_survivesTheReplacePath() {
        String key = "encoding/replace.bin";
        adminS3().putObject(b -> b.bucket(BUCKET).key(key), RequestBody.fromBytes(new byte[] {1}));

        gateway().replaceObjectMetadata(BUCKET, key, Map.of(NAME, CJK), Map.of(), null);

        assertThat(gateway().getObjectMetadata(BUCKET, key).userMetadata().get(NAME))
                .isEqualTo(CJK);
    }

    /** Latin-1 is stored as it was before the encoding existed — read raw, so a needless rewrite
     *  shows up here — and comes back unchanged through the decoding read. */
    @Test
    void aLatin1Value_isStoredUnencodedAndReadsBackUnchanged() throws Exception {
        String sent = "Gr\u00fc\u00dfe.mp4";
        String key = "encoding/latin1.bin";

        create(key, sent);

        assertThat(adminS3().headObject(b -> b.bucket(BUCKET).key(key)).metadata())
                .containsEntry(NAME, sent);
        assertThat(gateway().getObjectMetadata(BUCKET, key).userMetadata()).containsEntry(NAME, sent);
    }

    private String createThenRead(String name, String value) throws Exception {
        String key = "encoding/" + name;
        create(key, value);
        return gateway().getObjectMetadata(BUCKET, key).userMetadata().get(NAME);
    }

    private void create(String key, String value) throws Exception {
        createThroughMultipart(
                BUCKET,
                key,
                new ObjectAttributes("application/octet-stream", null, null, null, null, Map.of(NAME, value)));
    }
}
