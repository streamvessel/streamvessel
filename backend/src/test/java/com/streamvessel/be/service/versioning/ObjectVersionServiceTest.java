package com.streamvessel.be.service.versioning;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.activity.ConnectionActivityAction;
import com.streamvessel.be.activity.ConnectionActivityRecorder;
import com.streamvessel.be.activity.ConnectionActor;
import com.streamvessel.be.controller.dto.RestoredVersionDto;
import com.streamvessel.be.controller.dto.VersionRestoreRequest;
import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.WriteConflictException;
import com.streamvessel.be.service.storage.CopiedObject;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.storage.ObjectVersionPage;
import com.streamvessel.be.service.storage.ProviderCapabilities;
import com.streamvessel.be.service.storage.ServerSideMultipartCopy;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.time.Instant;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class ObjectVersionServiceTest {
    private static final ConnectionActor ACTOR =
            ConnectionActor.owner(UUID.fromString("00000000-0000-0000-0000-000000000001"), 1L);
    private final ConnectionActivityRecorder activity = mock(ConnectionActivityRecorder.class);

    private static final String BUCKET = "bucket";
    private static final String KEY = "notes.txt";

    private final StorageGateway gw = mock(StorageGateway.class);
    private final ObjectVersionService service = new ObjectVersionService(mock(S3Service.class), activity);

    private static ObjectMeta meta(String versionId, String eTag, long size, String storageClass) {
        Map<String, Object> raw = new LinkedHashMap<>();
        raw.put("Content-Length", size);
        raw.put("ETag", eTag);
        raw.put(ObjectMeta.VERSION_ID, versionId);
        return new ObjectMeta(raw, Map.of(), storageClass);
    }

    private void provider(ProviderCapabilities.Provider provider) {
        when(gw.capabilities()).thenReturn(ProviderCapabilities.of(provider));
    }

    private void versions(ObjectMeta old, ObjectMeta current) {
        when(gw.getObjectVersionMetadata(BUCKET, KEY, "v1")).thenReturn(old);
        when(gw.getObjectMetadata(BUCKET, KEY)).thenReturn(current);
        when(gw.copyObject(any(), any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(new CopiedObject(new Date(), "v4", "\"e1\""));
    }

    @Test
    void aRestoreCopiesTheVersionOnTopInItsOwnStorageClassAndNamesWhatItReplaced() {
        provider(ProviderCapabilities.Provider.AWS);
        versions(meta("v1", "\"e1\"", 3, "STANDARD_IA"), meta("v3", "\"e3\"", 5, null));

        RestoredVersionDto restored =
                service.restore(gw, ACTOR, BUCKET, new VersionRestoreRequest(KEY, "v1", "v3", "\"e3\""));

        verify(gw).copyObject(BUCKET, KEY, "v1", BUCKET, KEY, "STANDARD_IA", null, "\"e3\"");
        assertThat(restored.versionId()).isEqualTo("v4");
        assertThat(restored.restoredFromVersionId()).isEqualTo("v1");
        assertThat(restored.replacedVersionId()).isEqualTo("v3");
    }

    @Test
    void aRestoresActivityNamesTheVersionByWhenItWasWritten() {
        provider(ProviderCapabilities.Provider.AWS);
        ObjectMeta old = meta("v1", "\"e1\"", 3, null);
        Date written = Date.from(Instant.parse("2026-12-20T08:00:00Z"));
        old.rawMetadata().put("Last-Modified", written);
        versions(old, meta("v3", "\"e3\"", 5, null));

        service.restore(gw, ACTOR, BUCKET, new VersionRestoreRequest(KEY, "v1", "v3", "\"e3\""));

        verify(activity).recordDone(ACTOR, ConnectionActivityAction.RESTORE, BUCKET, KEY, "v1", written.toInstant());
    }

    /** The version id catches what an ETag cannot: a metadata-only edit, or A then B then A again. */
    @Test
    void anotherCurrentVersionRefusesTheRestoreBeforeAnythingIsWritten() {
        provider(ProviderCapabilities.Provider.AWS);
        versions(meta("v1", "\"e1\"", 3, null), meta("v5", "\"e3\"", 5, null));

        assertThatThrownBy(
                        () -> service.restore(gw, ACTOR, BUCKET, new VersionRestoreRequest(KEY, "v1", "v3", "\"e3\"")))
                .isInstanceOf(WriteConflictException.class);
        verify(gw, never()).copyObject(any(), any(), any(), any(), any(), any(), any(), any());
    }

    /** Where the provider does not honour If-Match, the ETag is compared before the copy, as a save does. */
    @Test
    void aStaleETagRefusesTheRestoreOnAProviderWithoutIfMatch() {
        provider(ProviderCapabilities.Provider.S3_COMPATIBLE);
        versions(meta("v1", "\"e1\"", 3, null), meta("v3", "\"changed\"", 5, null));

        assertThatThrownBy(
                        () -> service.restore(gw, ACTOR, BUCKET, new VersionRestoreRequest(KEY, "v1", null, "\"e3\"")))
                .isInstanceOf(WriteConflictException.class);
        verify(gw, never()).copyObject(any(), any(), any(), any(), any(), any(), any(), any());
    }

    /** The provider's 412 on the copy's own If-Match is the same conflict. */
    @Test
    void aProviderRefusingTheCopysIfMatchIsAWriteConflict() {
        provider(ProviderCapabilities.Provider.AWS);
        versions(meta("v1", "\"e1\"", 3, null), meta("v3", "\"e3\"", 5, null));
        when(gw.copyObject(any(), any(), any(), any(), any(), any(), any(), any()))
                .thenThrow(StorageException.service("PreconditionFailed", 412, "precondition failed", null));

        assertThatThrownBy(
                        () -> service.restore(gw, ACTOR, BUCKET, new VersionRestoreRequest(KEY, "v1", "v3", "\"e3\"")))
                .isInstanceOf(WriteConflictException.class);
    }

    /** A deleted file has no current version; a restore without pins brings the old version back. */
    @Test
    void aDeletedFileIsRestoredWhenNothingWasPinned() {
        provider(ProviderCapabilities.Provider.AWS);
        when(gw.getObjectVersionMetadata(BUCKET, KEY, "v1")).thenReturn(meta("v1", "\"e1\"", 3, null));
        when(gw.getObjectMetadata(BUCKET, KEY)).thenThrow(notFound());
        when(gw.copyObject(any(), any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(new CopiedObject(new Date(), "v4", "\"e1\""));

        RestoredVersionDto restored =
                service.restore(gw, ACTOR, BUCKET, new VersionRestoreRequest(KEY, "v1", null, null));

        assertThat(restored.replacedVersionId()).isNull();
        verify(gw).copyObject(eq(BUCKET), eq(KEY), eq("v1"), eq(BUCKET), eq(KEY), isNull(), isNull(), isNull());
    }

    /** The listing shows a deleted file's delete marker as latest; pinning it is what the caller saw. */
    @Test
    void aDeletedFilePinnedToItsDeleteMarkerIsRestored() {
        deletedUnder("m9");

        RestoredVersionDto restored =
                service.restore(gw, ACTOR, BUCKET, new VersionRestoreRequest(KEY, "v1", "m9", null));

        assertThat(restored.versionId()).isEqualTo("v4");
        assertThat(restored.replacedVersionId()).isNull();
        verify(gw).copyObject(eq(BUCKET), eq(KEY), eq("v1"), eq(BUCKET), eq(KEY), isNull(), isNull(), isNull());
    }

    @Test
    void aDeletedFilePinnedToAnotherVersionIsAWriteConflict() {
        deletedUnder("m9");

        assertThatThrownBy(() -> service.restore(gw, ACTOR, BUCKET, new VersionRestoreRequest(KEY, "v1", "v3", null)))
                .isInstanceOf(WriteConflictException.class);
        verify(gw, never()).copyObject(any(), any(), any(), any(), any(), any(), any(), any());
    }

    /** A deleted file has no ETag, so an ETag pin cannot hold, If-Match or not. */
    @Test
    void aDeletedFilePinnedToAnETagIsAWriteConflict() {
        deletedUnder("m9");

        assertThatThrownBy(
                        () -> service.restore(gw, ACTOR, BUCKET, new VersionRestoreRequest(KEY, "v1", null, "\"e3\"")))
                .isInstanceOf(WriteConflictException.class);
        verify(gw, never()).copyObject(any(), any(), any(), any(), any(), any(), any(), any());
    }

    /** A HEAD on a file from before versioning sends no version id; the listing calls it "null". */
    @Test
    void theNullVersionPinMatchesAHeadWithNoVersionId() {
        provider(ProviderCapabilities.Provider.AWS);
        versions(meta("v1", "\"e1\"", 3, null), meta(null, "\"e3\"", 5, null));

        RestoredVersionDto restored =
                service.restore(gw, ACTOR, BUCKET, new VersionRestoreRequest(KEY, "v1", "null", "\"e3\""));

        // The copy made a new version, so the "null" one survives and can be restored.
        assertThat(restored.replacedVersionId()).isEqualTo("null");
    }

    @Test
    void aStorageThatRenamesTheNullVersionLeavesNothingToUndoTo() {
        provider(ProviderCapabilities.Provider.AZURE);
        versions(meta("v1", "\"e1\"", 3, null), meta(null, "\"e3\"", 5, null));
        when(gw.copyObject(any(), any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(new CopiedObject(new Date(), "v4", "\"e1\""));

        RestoredVersionDto restored =
                service.restore(gw, ACTOR, BUCKET, new VersionRestoreRequest(KEY, "v1", "null", "\"e3\""));

        assertThat(restored.replacedVersionId()).isNull();
    }

    /** Where the copy itself is the new "null" version, it overwrote the old one: nothing to undo to. */
    @Test
    void aCopyWrittenAsTheNullVersionLeavesNothingToUndoTo() {
        provider(ProviderCapabilities.Provider.AWS);
        versions(meta("v1", "\"e1\"", 3, null), meta("null", "\"e3\"", 5, null));
        when(gw.copyObject(any(), any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(new CopiedObject(new Date(), "null", "\"e1\""));

        RestoredVersionDto restored =
                service.restore(gw, ACTOR, BUCKET, new VersionRestoreRequest(KEY, "v1", "null", "\"e3\""));

        assertThat(restored.replacedVersionId()).isNull();
    }

    /**
     * Over 5 GiB the copy goes in parts, each from the version, and the completion carries the ETag
     * pin. The answer names the version the completion made, not whatever a later HEAD finds.
     */
    @Test
    void aRestoreOverFiveGibCopiesInPartsAndNamesTheVersionTheCompletionMade() {
        provider(ProviderCapabilities.Provider.AWS);
        long size = ServerSideMultipartCopy.SINGLE_COPY_MAX_BYTES + 1;
        Date madeAt = new Date(1_700_000_000_000L);
        versions(meta("v1", "\"e1\"", size, "STANDARD_IA"), meta("v3", "\"e3\"", 5, null));
        when(gw.createMultipartUpload(eq(BUCKET), eq(KEY), any())).thenReturn("upload-1");
        when(gw.uploadPartCopy(
                        eq(BUCKET),
                        eq(KEY),
                        eq("upload-1"),
                        anyInt(),
                        eq(BUCKET),
                        eq(KEY),
                        eq("v1"),
                        anyLong(),
                        anyLong(),
                        any()))
                .thenReturn("\"part\"");
        when(gw.completeMultipartUpload(eq(BUCKET), eq(KEY), eq("upload-1"), any(), eq("\"e3\"")))
                .thenReturn(new CopiedObject(null, "v4", "\"e4-2\""));
        ObjectMeta made = meta("v4", "\"e4-2\"", size, "STANDARD_IA");
        made.rawMetadata().put("Last-Modified", madeAt);
        when(gw.getObjectVersionMetadata(BUCKET, KEY, "v4")).thenReturn(made);

        RestoredVersionDto restored =
                service.restore(gw, ACTOR, BUCKET, new VersionRestoreRequest(KEY, "v1", "v3", "\"e3\""));

        assertThat(restored.versionId()).isEqualTo("v4");
        assertThat(restored.etag()).isEqualTo("\"e4-2\"");
        assertThat(restored.replacedVersionId()).isEqualTo("v3");
        verify(gw, never()).copyObject(any(), any(), any(), any(), any(), any(), any(), any());
    }

    /** The restore has landed; a failed read of its date must not turn it into an error to retry. */
    @Test
    void aRestoreOverFiveGibThatCannotReadItsDateStillSucceeds() {
        provider(ProviderCapabilities.Provider.AWS);
        versions(
                meta("v1", "\"e1\"", ServerSideMultipartCopy.SINGLE_COPY_MAX_BYTES + 1, null),
                meta("v3", "\"e3\"", 5, null));
        when(gw.createMultipartUpload(eq(BUCKET), eq(KEY), any())).thenReturn("upload-1");
        when(gw.uploadPartCopy(any(), any(), any(), anyInt(), any(), any(), any(), anyLong(), anyLong(), any()))
                .thenReturn("\"part\"");
        when(gw.completeMultipartUpload(any(), any(), any(), any(), eq("\"e3\"")))
                .thenReturn(new CopiedObject(null, "v4", "\"e4-2\""));
        when(gw.getObjectVersionMetadata(BUCKET, KEY, "v4"))
                .thenThrow(StorageException.service("InternalError", 500, "try again", null));

        RestoredVersionDto restored =
                service.restore(gw, ACTOR, BUCKET, new VersionRestoreRequest(KEY, "v1", "v3", "\"e3\""));

        assertThat(restored.versionId()).isEqualTo("v4");
        assertThat(restored.lastModified()).isNull();
    }

    @Test
    void aCompletionThatLostItsPinIsAWriteConflict() {
        provider(ProviderCapabilities.Provider.AWS);
        versions(
                meta("v1", "\"e1\"", ServerSideMultipartCopy.SINGLE_COPY_MAX_BYTES + 1, null),
                meta("v3", "\"e3\"", 5, null));
        when(gw.createMultipartUpload(eq(BUCKET), eq(KEY), any())).thenReturn("upload-1");
        when(gw.uploadPartCopy(any(), any(), any(), anyInt(), any(), any(), any(), anyLong(), anyLong(), any()))
                .thenReturn("\"part\"");
        when(gw.completeMultipartUpload(any(), any(), any(), any(), eq("\"e3\"")))
                .thenThrow(StorageException.service("PreconditionFailed", 412, "precondition failed", null));

        assertThatThrownBy(
                        () -> service.restore(gw, ACTOR, BUCKET, new VersionRestoreRequest(KEY, "v1", "v3", "\"e3\"")))
                .isInstanceOf(WriteConflictException.class);
        verify(gw).abortMultipartUpload(BUCKET, KEY, "upload-1");
    }

    private void deletedUnder(String markerId) {
        provider(ProviderCapabilities.Provider.AWS);
        when(gw.getObjectVersionMetadata(BUCKET, KEY, "v1")).thenReturn(meta("v1", "\"e1\"", 3, null));
        when(gw.getObjectMetadata(BUCKET, KEY)).thenThrow(notFound());
        when(gw.listKeyVersionsPage(BUCKET, KEY, 1, null, null))
                .thenReturn(new ObjectVersionPage(
                        List.of(new ObjectVersion(KEY, markerId, true, true, null, null, null, null)),
                        List.of(),
                        KEY,
                        markerId));
        when(gw.copyObject(any(), any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(new CopiedObject(new Date(), "v4", "\"e1\""));
    }

    /** Each entry carries what the caller may do at its key, so a recipient's actions follow the file, not the connection. */
    @Test
    void aVersionListingStampsEachEntryWithTheCallersAccessAtItsKey() {
        Instant at = Instant.parse("2026-12-21T12:00:00Z");
        when(gw.listVersionsPage(BUCKET, "", "/", 10, null, null))
                .thenReturn(new ObjectVersionPage(
                        List.of(
                                new ObjectVersion("read/a.txt", "m1", true, true, null, at, null, null),
                                new ObjectVersion("full/b.txt", "v1", true, false, 3L, at, "\"e\"", null)),
                        List.of(),
                        null,
                        null));
        when(gw.permissionAt(BUCKET, "read/a.txt")).thenReturn(SharePermission.READ);
        when(gw.historyAt(BUCKET, "read/a.txt")).thenReturn(HistoryAccess.SEE);
        when(gw.permissionAt(BUCKET, "full/b.txt")).thenReturn(SharePermission.FULL);
        when(gw.historyAt(BUCKET, "full/b.txt")).thenReturn(HistoryAccess.PURGE);

        var page = service.listVersions(gw, BUCKET, null, "", "/", null, null, 10);

        assertThat(page.versions())
                .extracting(entry -> entry.key() + " " + entry.permission() + " " + entry.history())
                .containsExactly("read/a.txt READ SEE", "full/b.txt FULL PURGE");
    }

    @Test
    void aVersionListingNeedsExactlyOneOfKeyAndPrefix() {
        assertBadRequest(() -> service.listVersions(gw, BUCKET, null, null, null, null, null, 10));
        assertBadRequest(() -> service.listVersions(gw, BUCKET, KEY, "", null, null, null, 10));
        assertBadRequest(() -> service.listVersions(gw, BUCKET, KEY, null, null, null, null, 1001));
        assertBadRequest(() -> service.listVersions(gw, BUCKET, KEY, null, null, null, "v1", 10));
        verify(gw, never()).listKeyVersionsPage(anyString(), anyString(), anyInt(), any(), any());
    }

    @Test
    void aVersionReadNeedsAVersionId() {
        assertBadRequest(() -> service.versionContent(gw, BUCKET, KEY, " "));
        assertBadRequest(() -> service.versionMetadata(gw, BUCKET, KEY, null));
    }

    private static void assertBadRequest(org.assertj.core.api.ThrowableAssert.ThrowingCallable call) {
        assertThatThrownBy(call)
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        e -> assertThat(e.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST));
    }

    private static StorageException notFound() {
        return StorageException.service("NoSuchKey", 404, "not found", null);
    }
}
