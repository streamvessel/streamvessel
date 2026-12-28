package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.CopyObjectRequest;
import software.amazon.awssdk.services.s3.model.CopyObjectResponse;
import software.amazon.awssdk.services.s3.model.CopyObjectResult;
import software.amazon.awssdk.services.s3.model.DeleteMarkerEntry;
import software.amazon.awssdk.services.s3.model.DeleteObjectRequest;
import software.amazon.awssdk.services.s3.model.HeadObjectRequest;
import software.amazon.awssdk.services.s3.model.HeadObjectResponse;
import software.amazon.awssdk.services.s3.model.ListObjectVersionsRequest;
import software.amazon.awssdk.services.s3.model.ListObjectVersionsResponse;
import software.amazon.awssdk.services.s3.model.ObjectVersion;

/** What the version calls send and how their answers are read, stubbed at the SDK. */
class V2StorageGatewayVersionTest {

    private static final String BUCKET = "bucket";
    private static final Instant NOON = Instant.parse("2026-12-21T12:00:00Z");

    private final S3Client s3 = mock(S3Client.class);
    private final V2StorageGateway gateway = new V2StorageGateway(s3, bucket -> null);

    private static ObjectVersion version(String key, String id, boolean latest, Instant at) {
        return ObjectVersion.builder()
                .key(key)
                .versionId(id)
                .isLatest(latest)
                .lastModified(at)
                .size(3L)
                .eTag("\"" + id + "\"")
                .storageClass("STANDARD")
                .build();
    }

    private static DeleteMarkerEntry marker(String key, String id, boolean latest, Instant at) {
        return DeleteMarkerEntry.builder()
                .key(key)
                .versionId(id)
                .isLatest(latest)
                .lastModified(at)
                .build();
    }

    private void listing(ListObjectVersionsResponse response) {
        when(s3.listObjectVersions(any(ListObjectVersionsRequest.class))).thenReturn(response);
    }

    /**
     * S3 restores a copy as STANDARD unless told otherwise, and MiniStack keeps the source's class,
     * so only the request itself can show the version's class is asked for.
     */
    @Test
    void aCopyFromAVersionAsksForItsStorageClassAndCarriesBothPins() {
        when(s3.copyObject(any(CopyObjectRequest.class)))
                .thenReturn(CopyObjectResponse.builder()
                        .versionId("v4")
                        .copyObjectResult(CopyObjectResult.builder()
                                .eTag("\"e4\"")
                                .lastModified(NOON)
                                .build())
                        .build());

        CopiedObject copied = gateway.copyObject(BUCKET, "a.txt", "v1", BUCKET, "a.txt", "STANDARD_IA", null, "\"e3\"");

        ArgumentCaptor<CopyObjectRequest> captor = ArgumentCaptor.forClass(CopyObjectRequest.class);
        verify(s3).copyObject(captor.capture());
        CopyObjectRequest sent = captor.getValue();
        assertThat(sent.sourceVersionId()).isEqualTo("v1");
        assertThat(sent.storageClassAsString()).isEqualTo("STANDARD_IA");
        assertThat(sent.ifMatch()).isEqualTo("\"e3\"");
        assertThat(sent.copySourceIfMatch()).isNull();
        assertThat(copied.versionId()).isEqualTo("v4");
        assertThat(copied.eTag()).isEqualTo("\"e4\"");
    }

    /** The current-object copy is unchanged: no version, no destination pin. */
    @Test
    void theCurrentObjectCopySendsNoVersion() {
        when(s3.copyObject(any(CopyObjectRequest.class)))
                .thenReturn(CopyObjectResponse.builder()
                        .copyObjectResult(
                                CopyObjectResult.builder().lastModified(NOON).build())
                        .build());

        gateway.copyObject(BUCKET, "a.txt", BUCKET, "b.txt", null, "\"e1\"");

        ArgumentCaptor<CopyObjectRequest> captor = ArgumentCaptor.forClass(CopyObjectRequest.class);
        verify(s3).copyObject(captor.capture());
        assertThat(captor.getValue().sourceVersionId()).isNull();
        assertThat(captor.getValue().ifMatch()).isNull();
        assertThat(captor.getValue().copySourceIfMatch()).isEqualTo("\"e1\"");
    }

    /** The SDK hands back versions and markers as two lists; the timeline is rebuilt from IsLatest and the dates. */
    @Test
    void versionsAndDeleteMarkersMergeIntoOneTimeline() {
        listing(ListObjectVersionsResponse.builder()
                .versions(
                        version("a.txt", "v3", false, NOON.plusSeconds(20)),
                        version("a.txt", "v2", false, NOON.plusMillis(10)),
                        version("a.txt", "v1", false, NOON.minusSeconds(60)))
                .deleteMarkers(marker("a.txt", "m2", true, NOON.plusSeconds(30)), marker("a.txt", "m1", false, NOON))
                .build());

        ObjectVersionPage page = gateway.listVersionsPage(BUCKET, "a.txt", null, 100, null, null);

        assertThat(page.versions())
                .extracting(com.streamvessel.be.service.storage.ObjectVersion::versionId)
                .as("latest first, then newest; within one second the marker above the version")
                .containsExactly("m2", "v3", "m1", "v2", "v1");
        assertThat(page.nextKeyMarker()).isNull();
    }

    /** {@code Prefix=a.txt} also lists {@code a.txt.bak}; one key's history stops at it. */
    @Test
    void oneKeysHistoryLeavesOutALongerKeyAndEndsThere() {
        listing(ListObjectVersionsResponse.builder()
                .versions(
                        version("a.txt", "v2", true, NOON),
                        version("a.txt", "v1", false, NOON.minusSeconds(5)),
                        version("a.txt.bak", "b1", true, NOON))
                .isTruncated(true)
                .nextKeyMarker("a.txt.bak")
                .nextVersionIdMarker("b1")
                .build());

        ObjectVersionPage page = gateway.listKeyVersionsPage(BUCKET, "a.txt", 3, null, null);

        assertThat(page.versions())
                .extracting(com.streamvessel.be.service.storage.ObjectVersion::versionId)
                .containsExactly("v2", "v1");
        assertThat(page.nextKeyMarker()).as("nothing of a.txt is left").isNull();
        assertThat(page.nextVersionIdMarker()).isNull();
    }

    /** A page that ends inside the key's history leads on to the rest of it. */
    @Test
    void oneKeysHistoryPagesWhileItLasts() {
        listing(ListObjectVersionsResponse.builder()
                .versions(version("a.txt", "v3", true, NOON), version("a.txt", "v2", false, NOON.minusSeconds(5)))
                .isTruncated(true)
                .nextKeyMarker("a.txt")
                .nextVersionIdMarker("v2")
                .build());

        ObjectVersionPage page = gateway.listKeyVersionsPage(BUCKET, "a.txt", 2, "a.txt", "v4");

        assertThat(page.nextKeyMarker()).isEqualTo("a.txt");
        assertThat(page.nextVersionIdMarker()).isEqualTo("v2");
        ArgumentCaptor<ListObjectVersionsRequest> captor = ArgumentCaptor.forClass(ListObjectVersionsRequest.class);
        verify(s3).listObjectVersions(captor.capture());
        assertThat(captor.getValue().prefix()).isEqualTo("a.txt");
        assertThat(captor.getValue().keyMarker()).isEqualTo("a.txt");
        assertThat(captor.getValue().versionIdMarker()).isEqualTo("v4");
        assertThat(captor.getValue().maxKeys()).isEqualTo(2);
    }

    /** A file written before versioning was on has the version id {@code "null"}, passed through as text. */
    @Test
    void theNullVersionIsReadAndAskedForAsText() {
        listing(ListObjectVersionsResponse.builder()
                .versions(version("a.txt", "null", true, NOON))
                .build());
        when(s3.headObject(any(HeadObjectRequest.class)))
                .thenReturn(HeadObjectResponse.builder()
                        .versionId("null")
                        .eTag("\"e\"")
                        .build());

        assertThat(gateway.listKeyVersionsPage(BUCKET, "a.txt", 10, null, null).versions())
                .extracting(com.streamvessel.be.service.storage.ObjectVersion::versionId)
                .containsExactly("null");
        ObjectMeta meta = gateway.getObjectVersionMetadata(BUCKET, "a.txt", "null");

        ArgumentCaptor<HeadObjectRequest> captor = ArgumentCaptor.forClass(HeadObjectRequest.class);
        verify(s3).headObject(captor.capture());
        assertThat(captor.getValue().versionId()).isEqualTo("null");
        assertThat(meta.versionId()).isEqualTo("null");
    }

    /** Properties shows the version id, so a HEAD carries it into the metadata, as S3 names it. */
    @Test
    void aHeadCarriesTheVersionIdIntoTheMetadata() {
        when(s3.headObject(any(HeadObjectRequest.class)))
                .thenReturn(HeadObjectResponse.builder().versionId("v7").build());

        ObjectMeta meta = gateway.getObjectMetadata(BUCKET, "a.txt");

        assertThat(meta.rawMetadata()).containsEntry("x-amz-version-id", "v7");
        assertThat(meta.versionId()).isEqualTo("v7");
    }

    /** A version page's folders come through for a listing with a delimiter. */
    @Test
    void aDelimitedVersionListingAnswersItsFolders() {
        listing(ListObjectVersionsResponse.builder()
                .commonPrefixes(p -> p.prefix("docs/"))
                .build());

        assertThat(gateway.listVersionsPage(BUCKET, "", "/", 10, null, null).commonPrefixes())
                .isEqualTo(List.of("docs/"));
    }

    // --- purge and undelete: the newest-entry guard runs here, for owners too ------------------

    private void newest(software.amazon.awssdk.services.s3.model.ObjectVersion latest) {
        listing(ListObjectVersionsResponse.builder()
                .versions(latest)
                .isTruncated(false)
                .build());
    }

    private void newestMarker(String id) {
        listing(ListObjectVersionsResponse.builder()
                .deleteMarkers(marker("a.txt", id, true, NOON))
                .isTruncated(false)
                .build());
    }

    @Test
    void purgingAnOlderVersionDeletesItByIdWithHistoryAndPurgeAlone() {
        newest(version("a.txt", "v3", true, NOON));

        gateway.deleteObjectVersion(
                BUCKET, "a.txt", "v1", java.util.EnumSet.of(FileOperation.HISTORY, FileOperation.PURGE));

        ArgumentCaptor<DeleteObjectRequest> captor = ArgumentCaptor.forClass(DeleteObjectRequest.class);
        verify(s3).deleteObject(captor.capture());
        assertThat(captor.getValue().versionId()).isEqualTo("v1");
    }

    @Test
    void purgingTheLatestVersionWithoutDeleteIsRefusedBeforeAnythingIsSent() {
        newest(version("a.txt", "v3", true, NOON));

        assertThatThrownBy(() -> gateway.deleteObjectVersion(
                        BUCKET, "a.txt", "v3", java.util.EnumSet.of(FileOperation.HISTORY, FileOperation.PURGE)))
                .isInstanceOf(FileOperationDeniedException.class);
        verify(s3, never()).deleteObject(any(DeleteObjectRequest.class));
    }

    @Test
    void anOwnerHoldingEverythingMayPurgeTheLatestMarker() {
        newestMarker("m1");

        gateway.deleteObjectVersion(BUCKET, "a.txt", "m1", FileOperation.all());

        verify(s3).deleteObject(any(DeleteObjectRequest.class));
    }

    @Test
    void removingTheLatestMarkerDeletesItById() {
        newestMarker("m2");

        gateway.removeDeleteMarker(BUCKET, "a.txt", "m2");

        ArgumentCaptor<DeleteObjectRequest> captor = ArgumentCaptor.forClass(DeleteObjectRequest.class);
        verify(s3).deleteObject(captor.capture());
        assertThat(captor.getValue().versionId()).isEqualTo("m2");
    }

    @Test
    void removeDeleteMarkerRefusesARealVersionAndAMarkerThatIsNotLatest() {
        newest(version("a.txt", "v3", true, NOON));
        assertThatThrownBy(() -> gateway.removeDeleteMarker(BUCKET, "a.txt", "v3"))
                .isInstanceOf(DeleteMarkerNotLatestException.class);

        newestMarker("m2");
        assertThatThrownBy(() -> gateway.removeDeleteMarker(BUCKET, "a.txt", "m1"))
                .isInstanceOf(DeleteMarkerNotLatestException.class);
        verify(s3, never()).deleteObject(any(DeleteObjectRequest.class));
    }
}
