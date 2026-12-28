package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.service.storage.ObjectAttributes;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.sync.RequestBody;

/** That a filename a header cannot carry survives both write sites, and what happens below them. */
class ContentDispositionEncodingIT extends AbstractMiniStackGatewayIT {

    private static final String BUCKET = "content-disposition-encoding-bucket";
    private static final String CJK = "attachment; filename=\"\u65e5\u672c.mp4\"";
    private static final String CJK_ENCODED =
            "attachment; filename=\"__.mp4\"; filename*=UTF-8''%E6%97%A5%E6%9C%AC.mp4";
    private static final String LATIN1 = "attachment; filename=\"Gr\u00fc\u00dfe.mp4\"";

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
    }

    /** Written through the SDK directly, below the gateway: the corruption the encoding prevents. */
    @Test
    void aCjkFilename_writtenVerbatim_isSilentlyCorrupted() {
        String key = "disposition/verbatim.bin";
        put(key, CJK);

        assertThat(stored(key))
                .as("the header arrived, so this is corruption rather than the backend dropping it")
                .isNotNull()
                .isNotEqualTo(CJK);
    }

    @Test
    void aCjkFilename_survivesTheCreateCall() throws Exception {
        String key = "disposition/create.bin";

        create(key, CJK);

        assertThat(stored(key)).isEqualTo(CJK_ENCODED);
    }

    /** The editor's path. */
    @Test
    void aCjkFilename_survivesTheReplacePath() {
        String key = "disposition/replace.bin";
        put(key, LATIN1);

        replace(key, CJK);

        assertThat(stored(key)).isEqualTo(CJK_ENCODED);
    }

    /** Read, save back, stored unchanged — the property that keeps POST /object/metadata safe to
     *  leave unvalidated. Nothing decoding on read is what makes it hold, so that is asserted too:
     *  a decoding read would hand the editor the CJK back and still land on the same stored bytes. */
    @Test
    void theEditorRoundTrip_storesTheSameBytes() {
        String key = "disposition/round-trip.bin";
        put(key, CJK_ENCODED);

        String asRead = read(key);
        replace(key, asRead);

        assertThat(asRead).isEqualTo(CJK_ENCODED);
        assertThat(stored(key)).isEqualTo(CJK_ENCODED);
    }

    /** Read raw, so a needless rewrite of a value that never needed one shows up here. */
    @Test
    void aLatin1Filename_isStoredVerbatimByBothWriteSites() throws Exception {
        String key = "disposition/latin1.bin";

        create(key, LATIN1);
        assertThat(stored(key)).isEqualTo(LATIN1);

        replace(key, LATIN1);
        assertThat(stored(key)).isEqualTo(LATIN1);
    }

    private String stored(String key) {
        return adminS3().headObject(b -> b.bucket(BUCKET).key(key)).contentDisposition();
    }

    private String read(String key) {
        return String.valueOf(
                gateway().getObjectMetadata(BUCKET, key).rawMetadata().get("Content-Disposition"));
    }

    private void put(String key, String contentDisposition) {
        adminS3()
                .putObject(
                        b -> b.bucket(BUCKET).key(key).contentDisposition(contentDisposition),
                        RequestBody.fromBytes(new byte[] {1}));
    }

    private void replace(String key, String contentDisposition) {
        gateway().replaceObjectMetadata(BUCKET, key, Map.of(), Map.of("Content-Disposition", contentDisposition), null);
    }

    private void create(String key, String contentDisposition) throws Exception {
        createThroughMultipart(
                BUCKET,
                key,
                new ObjectAttributes("application/octet-stream", null, null, null, contentDisposition, Map.of()));
    }
}
