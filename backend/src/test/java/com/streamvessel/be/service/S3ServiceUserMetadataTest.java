package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.ObjectMetadataDto;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/**
 * What a caller may put in the user metadata of a multipart create. Every key becomes an
 * {@code x-amz-meta-<key>} request header, so the accepted range is narrower than "any string".
 */
@ExtendWith(MockitoExtension.class)
class S3ServiceUserMetadataTest {

    private static final String BUCKET = "bucket";
    private static final String KEY = "videos/big.mp4";
    private static final String CONTENT_TYPE = "video/mp4";
    private static final int CEILING_BYTES = 2048;

    @Mock
    private StorageGateway gateway;

    private final S3Service s3Service = new S3Service();

    /** Two entries that each fit but together do not: the ceiling has to accumulate across the map,
     *  and every single-entry case passes just as well if it does not. */
    @Test
    void twoEntriesThatJointlyExceedTheCeiling_areRejected() {
        Map<String, String> metadata = new LinkedHashMap<>();
        metadata.put("first", "a".repeat(CEILING_BYTES / 2));
        metadata.put("second", "b".repeat(CEILING_BYTES / 2));

        assertRejected(metadata);
    }

    @Test
    void createMultipartUpload_carriesUserMetadataToTheBackend() {
        Map<String, String> metadata = Map.of("copied-from", "conn-a", "original-key", "a/b.mp4");
        when(gateway.createMultipartUpload(BUCKET, KEY, attributes(metadata))).thenReturn("upload-1");

        assertThat(s3Service.createMultipartUpload(gateway, BUCKET, KEY, attributes(metadata)))
                .isEqualTo("upload-1");
    }

    @Test
    void createMultipartUpload_acceptsMetadataOnlyTheSignedFormWouldPushOverTheCeiling() {
        Map<String, String> metadata = Map.of("note", "é".repeat(900));
        when(gateway.createMultipartUpload(BUCKET, KEY, attributes(metadata))).thenReturn("upload-1");

        assertThat(s3Service.createMultipartUpload(gateway, BUCKET, KEY, attributes(metadata)))
                .isEqualTo("upload-1");
    }

    @Test
    void withoutUserMetadata_theAttributesCarryAnEmptyMap() {
        assertThat(attributes(null).userMetadata()).isEmpty();
    }

    @Test
    void aKeyThatIsNotAHeaderToken_isRejected() {
        assertRejected(Map.of("copied from", "conn-a"));
        assertRejected(Map.of("copied:from", "conn-a"));
        assertRejected(Map.of("copied\nfrom", "conn-a"));
    }

    @Test
    void twoKeysDifferingOnlyInCase_areRejected() {
        Map<String, String> metadata = new LinkedHashMap<>();
        metadata.put("Copied-From", "conn-a");
        metadata.put("copied-from", "conn-b");

        assertRejected(metadata);
    }

    @Test
    void aControlCharacterInAValue_isRejected() {
        assertRejected(Map.of("copied-from", "conn\na"));
        assertRejected(Map.of("copied-from", "conn" + (char) 0x7f + "a"));
        assertRejected(Map.of("copied-from", "conn" + (char) 0x9f + "a"));
    }

    /** No encoding carries it — UTF-8 turns a lone surrogate into a `?`, so it is refused rather
     *  than stored as one. */
    @Test
    void anUnpairedSurrogate_isRejected() {
        assertRejected(Map.of("original-name", "a" + (char) 0xd800 + "b.mp4"));
    }

    /** The service hands the value on as typed — the gateway is where it is encoded. */
    @Test
    void aValueAboveLatin1_isAccepted() {
        Map<String, String> metadata = Map.of("original-name", "\u65e5\u672c.mp4", "note", "party \ud83c\udf89");
        when(gateway.createMultipartUpload(BUCKET, KEY, attributes(metadata))).thenReturn("upload-1");

        assertThat(s3Service.createMultipartUpload(gateway, BUCKET, KEY, attributes(metadata)))
                .isEqualTo("upload-1");
    }

    /** The ceiling is S3's, and it applies to what goes on the wire: encoded, this value is a third
     *  larger than its own bytes. */
    @Test
    void aValueOverTheCeilingOnlyOnceEncoded_isRejected() {
        assertRejected(Map.of("k", "\u65e5".repeat(600)));
    }

    /** Latin-1 round-trips intact, so an accented filename must not be refused. */
    @Test
    void aLatin1Value_isAccepted() {
        Map<String, String> metadata = Map.of("original-name", "Gr\u00fc\u00dfe.mp4");
        when(gateway.createMultipartUpload(BUCKET, KEY, attributes(metadata))).thenReturn("upload-1");

        assertThat(s3Service.createMultipartUpload(gateway, BUCKET, KEY, attributes(metadata)))
                .isEqualTo("upload-1");
    }

    @Test
    void aSpaceInAValue_isAccepted() {
        Map<String, String> metadata = Map.of("original-name", "holiday video.mp4");
        when(gateway.createMultipartUpload(BUCKET, KEY, attributes(metadata))).thenReturn("upload-1");

        assertThat(s3Service.createMultipartUpload(gateway, BUCKET, KEY, attributes(metadata)))
                .isEqualTo("upload-1");
    }

    /** A JSON null value reaches here as a null map entry, which would otherwise NPE on the way to
     *  the header. */
    @Test
    void aNullValue_isRejected() {
        Map<String, String> metadata = new HashMap<>();
        metadata.put("copied-from", null);

        assertRejected(metadata);
    }

    @Test
    void metadataAtTheCeiling_isAccepted() {
        Map<String, String> metadata = Map.of("k", "a".repeat(CEILING_BYTES - 1));
        when(gateway.createMultipartUpload(BUCKET, KEY, attributes(metadata))).thenReturn("upload-1");

        assertThat(s3Service.createMultipartUpload(gateway, BUCKET, KEY, attributes(metadata)))
                .isEqualTo("upload-1");
    }

    @Test
    void metadataOverTheCeiling_isRejected() {
        assertRejected(Map.of("k", "a".repeat(CEILING_BYTES)));
    }

    /** Latin-1 costs two bytes each, so a value at half the ceiling in characters is over it. */
    @Test
    void aLatin1ValueOverTheCeilingInBytes_isRejected() {
        assertRejected(Map.of("k", "\u00fc".repeat(CEILING_BYTES / 2)));
    }

    /**
     * The one path these rules deliberately do not govern. It replaces metadata an object
     * already carries, so refusing a value written before the rules existed left that object
     * uneditable — the value comes back on read and goes out again on save.
     */
    @Test
    void setObjectMetadata_acceptsAValueTheCreateCallRefuses() {
        Map<String, String> withAControlCharacter = Map.of("original-name", "a" + (char) 0x01 + "b.mp4");
        assertRejected(withAControlCharacter);
        when(gateway.getObjectMetadata(BUCKET, KEY)).thenReturn(new ObjectMeta(Map.of(), Map.of(), null));

        s3Service.setObjectMetadata(gateway, BUCKET, KEY, dto("original-name", "a" + (char) 0x01 + "b.mp4"));

        verify(gateway).replaceObjectMetadata(BUCKET, KEY, withAControlCharacter, Map.of(), null);
    }

    /**
     * The load-bearing half of a merge. The gateway copies the object onto itself with
     * MetadataDirective.REPLACE, which keeps only the headers it is handed — so a merge that sent
     * the user entries alone would strip the object's Content-Type as a side effect of adding a tag.
     */
    @Test
    void mergeUserMetadata_carriesTheObjectsSystemHeadersBackAcross() {
        Map<String, Object> headers = Map.of("Content-Type", CONTENT_TYPE, "Cache-Control", "max-age=60");
        when(gateway.getObjectMetadata(BUCKET, KEY)).thenReturn(new ObjectMeta(headers, Map.of("author", "ana"), null));

        s3Service.mergeUserMetadata(gateway, BUCKET, KEY, Map.of("reviewed", "yes"), null);

        verify(gateway).replaceObjectMetadata(BUCKET, KEY, Map.of("author", "ana", "reviewed", "yes"), headers, null);
    }

    @Test
    void mergeUserMetadata_replacesNamedEntriesDropsRemovedOnesAndLeavesTheRest() {
        when(gateway.getObjectMetadata(BUCKET, KEY))
                .thenReturn(
                        new ObjectMeta(Map.of(), Map.of("author", "ana", "stage", "draft", "note", "keep me"), null));

        s3Service.mergeUserMetadata(gateway, BUCKET, KEY, Map.of("stage", "final"), List.of("author"));

        verify(gateway).replaceObjectMetadata(BUCKET, KEY, Map.of("stage", "final", "note", "keep me"), Map.of(), null);
    }

    /** S3 stores names lower-cased and hands them back that way, so an entry named 'Stage' has to
     *  land on the stored 'stage' rather than beside it. */
    @Test
    void mergeUserMetadata_matchesStoredNamesRegardlessOfTheCaseItIsGiven() {
        when(gateway.getObjectMetadata(BUCKET, KEY))
                .thenReturn(new ObjectMeta(Map.of(), Map.of("stage", "draft", "author", "ana"), null));

        s3Service.mergeUserMetadata(gateway, BUCKET, KEY, Map.of("Stage", "final"), List.of("Author"));

        verify(gateway).replaceObjectMetadata(BUCKET, KEY, Map.of("stage", "final"), Map.of(), null);
    }

    @Test
    void systemHeaders_reachTheBackendUntouched() {
        ObjectAttributes attributes = new ObjectAttributes(
                CONTENT_TYPE,
                "gzip",
                "de-DE",
                "max-age=3600",
                "attachment; filename=\"Gr\u00fc\u00dfe.mp4\"",
                Map.of("copied-from", "conn-a"));
        when(gateway.createMultipartUpload(BUCKET, KEY, attributes)).thenReturn("upload-1");

        assertThat(s3Service.createMultipartUpload(gateway, BUCKET, KEY, attributes))
                .isEqualTo("upload-1");
    }

    @Test
    void mergeUserMetadata_carriesTheObjectsStorageClassBackAcross() {
        when(gateway.getObjectMetadata(BUCKET, KEY)).thenReturn(new ObjectMeta(Map.of(), Map.of(), "STANDARD_IA"));

        s3Service.mergeUserMetadata(gateway, BUCKET, KEY, Map.of("reviewed", "yes"), null);

        verify(gateway).replaceObjectMetadata(BUCKET, KEY, Map.of("reviewed", "yes"), Map.of(), "STANDARD_IA");
    }

    /**
     * The editor's list is free text and this endpoint is deliberately unvalidated, so a
     * Storage-Class entry in it must not reach the copy — a transition costs money and is not what
     * "edit metadata" asks for.
     */
    @Test
    void setObjectMetadata_takesTheStorageClassFromTheObjectRatherThanTheRequest() {
        when(gateway.getObjectMetadata(BUCKET, KEY)).thenReturn(new ObjectMeta(Map.of(), Map.of(), "GLACIER_IR"));
        ObjectMetadataDto sent = dto("author", "ana");
        sent.setMetadata(List.of(new ObjectMetadataDto.KeyValue<>("Storage-Class", "STANDARD")));

        s3Service.setObjectMetadata(gateway, BUCKET, KEY, sent);

        verify(gateway)
                .replaceObjectMetadata(
                        BUCKET, KEY, Map.of("author", "ana"), Map.of("Storage-Class", "STANDARD"), "GLACIER_IR");
    }

    private static ObjectAttributes attributes(Map<String, String> userMetadata) {
        return new ObjectAttributes(CONTENT_TYPE, null, null, null, null, userMetadata);
    }

    private static ObjectMetadataDto dto(String key, String value) {
        ObjectMetadataDto dto = new ObjectMetadataDto();
        dto.setUserMetadata(List.of(new ObjectMetadataDto.KeyValue<>(key, value)));
        dto.setMetadata(List.of());
        return dto;
    }

    /** A refusal must land before the upload is opened: an upload created and then abandoned bills
     *  for its parts until something aborts it, and nothing would. */
    private void assertRejected(Map<String, String> metadata) {
        assertThatThrownBy(() -> s3Service.createMultipartUpload(gateway, BUCKET, KEY, attributes(metadata)))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);
        verifyNoInteractions(gateway);
    }

    /** Reading the link's lifetime can wait on STS, so the request is refused before it. */
    @Test
    void theWebAppsUploadLinkRefusesMetadataOverTheCeilingBeforeTouchingStorage() {
        assertThatThrownBy(() -> s3Service.getPresignedUploadLinkInternal(
                        gateway, BUCKET, KEY, attributes(Map.of("note", "é".repeat(900)))))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);
        verifyNoInteractions(gateway);
    }

    /** 900 Latin-1 characters fit stored but not signed; see UserMetadataRulesTest. */
    @Test
    void presignUploadRefusesMetadataOverTheCeilingOnceSigned() {
        assertThatThrownBy(() -> s3Service.presignUpload(
                        gateway, BUCKET, KEY, 15, false, attributes(Map.of("note", "é".repeat(900)))))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("once signed")
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);
        verifyNoInteractions(gateway);
    }

    @Test
    void presignUploadDoesNotBlameSigningForMetadataTooLargeEvenStored() {
        assertThatThrownBy(() -> s3Service.presignUpload(
                        gateway, BUCKET, KEY, 15, false, attributes(Map.of("note", "a".repeat(3000)))))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("2048-byte limit S3 applies to user metadata")
                .hasMessageNotContaining("signed");
        verifyNoInteractions(gateway);
    }
}
