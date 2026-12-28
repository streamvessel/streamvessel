package com.streamvessel.be.transfer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import com.streamvessel.be.service.storage.UploadedPart;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import software.amazon.awssdk.core.exception.AbortedException;
import software.amazon.awssdk.http.Abortable;

class ObjectMoverTest {

    private StorageGateway source;
    private StorageGateway destination;
    private ObjectMover mover;
    private RecordingCheckpoint checkpoint;

    /** Records what {@link ObjectMover} reports back, and lets a test choose whether a failure
     *  should discard the upload — that decision belongs to the caller, not to {@link ObjectMover}
     *  itself, so it is never hardcoded here. */
    private static final class RecordingCheckpoint implements ObjectMover.MultipartCheckpoint {
        int blockingCallsFinished;
        private final List<MultipartPart> parts = new ArrayList<>();
        private final List<String> abandonedWithoutReplacementIds = new ArrayList<>();
        private String startedUploadId;
        private long startedPartSize;
        private String startedExpectedETag;
        private ObjectAttributes startedAttributes;
        private List<String> startedAbandonedUploadIds;
        private int startedCalls;
        private int resumedCalls;
        private List<MultipartPart> resumedParts;
        private boolean abandon;

        @Override
        public void uploadStarted(
                String uploadId,
                long partSize,
                String expectedETag,
                ObjectAttributes attributes,
                List<String> abandonedUploadIds) {
            startedCalls++;
            startedUploadId = uploadId;
            startedPartSize = partSize;
            startedExpectedETag = expectedETag;
            startedAttributes = attributes;
            startedAbandonedUploadIds = abandonedUploadIds;
            parts.clear();
        }

        @Override
        public void resumed(List<MultipartPart> confirmedParts) {
            resumedCalls++;
            // Copied, not aliased: ObjectMover keeps mutating its own list after this call, so
            // storing the reference would let this field silently drift to the final part count.
            resumedParts = new ArrayList<>(confirmedParts);
        }

        public void blockingCallFinished() {
            blockingCallsFinished++;
        }

        @Override
        public void partCompleted(MultipartPart part) {
            parts.add(part);
        }

        @Override
        public void abandonedWithoutReplacement(String uploadId) {
            abandonedWithoutReplacementIds.add(uploadId);
        }

        @Override
        public boolean abandonOn(RuntimeException failure) {
            return abandon;
        }
    }

    @BeforeEach
    void setUp() {
        source = mock(StorageGateway.class);
        destination = mock(StorageGateway.class);
        checkpoint = new RecordingCheckpoint();

        TransferProperties properties = new TransferProperties();
        properties.setPartSizeBytes(5L * 1024 * 1024);
        properties.setServerSideCopyLimitBytes(8L * 1024 * 1024);
        mover = new ObjectMover(properties);

        when(source.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(
                        Map.of("Content-Type", "text/plain", "Cache-Control", "max-age=60"),
                        Map.of("origin", "unit"),
                        "STANDARD"));
        when(destination.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("Content-Type", "text/plain"), Map.of("origin", "unit"), "STANDARD"));
    }

    private boolean copy(StorageGateway from, boolean serverSideEligible, ObjectCopy object) {
        return copy(from, serverSideEligible, object, null);
    }

    private boolean copy(
            StorageGateway from,
            boolean serverSideEligible,
            ObjectCopy object,
            ObjectMover.UploadCheckpoint resumeFrom) {
        return copy(from, serverSideEligible, object, resumeFrom, null);
    }

    private boolean copy(
            StorageGateway from,
            boolean serverSideEligible,
            ObjectCopy object,
            ObjectMover.UploadCheckpoint resumeFrom,
            ObjectMeta knownSourceMeta) {
        return mover.copy(from, destination, serverSideEligible, object, resumeFrom, checkpoint, knownSourceMeta);
    }

    @Test
    void smallObjectOnOneConnectionIsCopiedServerSideInOneCall() {
        when(destination.copyObject("src", "a/one.txt", "dst", "b/one.txt", "STANDARD", null))
                .thenReturn(new Date());

        boolean serverSide = copy(destination, true, new ObjectCopy("src", "a/one.txt", 512, "dst", "b/one.txt"));

        assertThat(serverSide).isTrue();
        // Reading the class to carry it costs the HEAD this path used to skip entirely.
        verify(destination).copyObject("src", "a/one.txt", "dst", "b/one.txt", "STANDARD", null);
        verify(destination, never()).createMultipartUpload(any(), any(), any());
        verify(destination).getObjectMetadata("src", "a/one.txt");
        // Finding 3: no existing upload to abandon here, so abandonIfResuming is a no-op and must
        // not cost a second checkpoint flush on top of the one the metadata read already earned.
        assertThat(checkpoint.blockingCallsFinished).isEqualTo(1);
    }

    @Test
    void aServerSideCopyCarriesTheSourcesStorageClass() {
        when(destination.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("Content-Type", "text/plain"), Map.of(), "STANDARD_IA"));
        when(destination.copyObject("src", "a/one.txt", "dst", "b/one.txt", "STANDARD_IA", null))
                .thenReturn(new Date());

        copy(destination, true, new ObjectCopy("src", "a/one.txt", 512, "dst", "b/one.txt"));

        verify(destination).copyObject("src", "a/one.txt", "dst", "b/one.txt", "STANDARD_IA", null);
    }

    /** AWS omits the storage-class header on a HEAD for a `STANDARD` object, so {@code null} — not
     *  the literal string "STANDARD" — is the common real case (finding 4). */
    @Test
    void aSourceWithNoReportedStorageClassSendsNoneOnTheServerSideCopy() {
        when(destination.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("Content-Type", "text/plain"), Map.of(), null));
        when(destination.copyObject("src", "a/one.txt", "dst", "b/one.txt", null, null))
                .thenReturn(new Date());

        copy(destination, true, new ObjectCopy("src", "a/one.txt", 512, "dst", "b/one.txt"));

        verify(destination).copyObject("src", "a/one.txt", "dst", "b/one.txt", null, null);
    }

    @Test
    void aDestinationThatRejectsTheSourcesStorageClassFailsTheObjectRatherThanFallingBackToStandard() {
        when(destination.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("Content-Type", "text/plain"), Map.of(), "GLACIER_IR"));
        when(destination.copyObject("src", "a/one.txt", "dst", "b/one.txt", "GLACIER_IR", null))
                .thenThrow(StorageException.service("InvalidStorageClass", 400, "unsupported storage class", null));

        assertThatThrownBy(() -> copy(destination, true, new ObjectCopy("src", "a/one.txt", 512, "dst", "b/one.txt")))
                .isInstanceOf(StorageException.class);
    }

    /** Finding 3: a MOVE already HEADs the source for its own pre-delete check, so {@code
     *  TransferRunner} passes that {@link ObjectMeta} through rather than paying for a second one. */
    @Test
    void aKnownSourceMetaIsUsedInsteadOfANewHead() {
        ObjectMeta known = new ObjectMeta(Map.of("Content-Type", "text/plain"), Map.of(), "STANDARD_IA");
        when(destination.copyObject("src", "a/one.txt", "dst", "b/one.txt", "STANDARD_IA", null))
                .thenReturn(new Date());

        mover.copy(
                destination,
                destination,
                true,
                new ObjectCopy("src", "a/one.txt", 512, "dst", "b/one.txt"),
                null,
                checkpoint,
                known);

        verify(destination, never()).getObjectMetadata(any(), any());
        verify(destination).copyObject("src", "a/one.txt", "dst", "b/one.txt", "STANDARD_IA", null);
        // No HEAD happened here at all, so this call owes no checkpoint flush for one.
        assertThat(checkpoint.blockingCallsFinished).isZero();
    }

    /** The other half of finding 3: when {@code abandonIfResuming} does real work, it still earns
     *  its own checkpoint flush, on top of the metadata read's - and a confirmed-gone id needs no
     *  further tracking. */
    @Test
    void anActualAbandonStillCreditsItsOwnCheckpointFlush() {
        ObjectMover.UploadCheckpoint noLongerNeeded = new ObjectMover.UploadCheckpoint(
                "u-shrunk", 5L * 1024 * 1024, "\"rev-1\"", DEFAULT_ATTRIBUTES, List.of());
        when(destination.copyObject("src", "a/one.txt", "dst", "b/one.txt", "STANDARD", null))
                .thenReturn(new Date());
        // Finding 3: only NoSuchUpload confirms the upload is gone - a bare successful return is not
        // trusted as proof it will not reopen from a straggling part.
        Mockito.doThrow(StorageException.service("NoSuchUpload", 404, "no such upload", null))
                .when(destination)
                .abortMultipartUpload("dst", "b/one.txt", "u-shrunk");

        copy(destination, true, new ObjectCopy("src", "a/one.txt", 512, "dst", "b/one.txt"), noLongerNeeded);

        verify(destination).abortMultipartUpload("dst", "b/one.txt", "u-shrunk");
        // One flush for the metadata HEAD, a second for the abort that actually ran.
        assertThat(checkpoint.blockingCallsFinished).isEqualTo(2);
        assertThat(checkpoint.abandonedWithoutReplacementIds).isEmpty();
    }

    /**
     * Finding 3: a bare successful abort - one that merely returns, without confirming {@code
     * NoSuchUpload} - is not proof the upload is gone, but the object must still proceed by this
     * path: failing it here would only trade a leaked upload for a lost object. The id is recorded
     * instead, so a later terminal cleanup can still find and re-abort it even after this key's
     * checkpoint row is cleared on this object's own success.
     */
    @Test
    void anAbandonThatOnlyMerelySucceedsStillProceedsAndRecordsTheIdRatherThanFailingTheObject() {
        ObjectMover.UploadCheckpoint noLongerNeeded = new ObjectMover.UploadCheckpoint(
                "u-shrunk", 5L * 1024 * 1024, "\"rev-1\"", DEFAULT_ATTRIBUTES, List.of());
        when(destination.copyObject("src", "a/one.txt", "dst", "b/one.txt", "STANDARD", null))
                .thenReturn(new Date());

        boolean serverSide =
                copy(destination, true, new ObjectCopy("src", "a/one.txt", 512, "dst", "b/one.txt"), noLongerNeeded);

        assertThat(serverSide).isTrue();
        verify(destination).abortMultipartUpload("dst", "b/one.txt", "u-shrunk");
        verify(destination).copyObject("src", "a/one.txt", "dst", "b/one.txt", "STANDARD", null);
        assertThat(checkpoint.abandonedWithoutReplacementIds).containsExactly("u-shrunk");
    }

    @Test
    void objectPastTheCopyLimitIsCopiedServerSideInParts() {
        long size = 12L * 1024 * 1024;
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-1");
        when(destination.uploadPartCopy(
                        eq("dst"),
                        eq("b/big.bin"),
                        eq("u-1"),
                        anyInt(),
                        eq("src"),
                        eq("a/big.bin"),
                        anyLong(),
                        anyLong(),
                        isNull()))
                .thenReturn("etag");

        boolean serverSide = copy(destination, true, new ObjectCopy("src", "a/big.bin", size, "dst", "b/big.bin"));

        assertThat(serverSide).isTrue();
        verify(destination, times(3))
                .uploadPartCopy(
                        eq("dst"),
                        eq("b/big.bin"),
                        eq("u-1"),
                        anyInt(),
                        eq("src"),
                        eq("a/big.bin"),
                        anyLong(),
                        anyLong(),
                        isNull());
        verify(destination).completeMultipartUpload(eq("dst"), eq("b/big.bin"), eq("u-1"), any());
        verify(destination, never()).uploadPart(any(), any(), any(), anyInt(), any());
        assertThat(checkpoint.startedCalls).isEqualTo(1);
        assertThat(checkpoint.startedUploadId).isEqualTo("u-1");
        assertThat(checkpoint.parts).hasSize(3);
    }

    /** Finding 1: same-connection, so unlike the cross-connection multipart route, this one does
     *  carry the source's class — the destination is the same provider. */
    @Test
    void aServerSideMultipartUploadCarriesTheSourcesStorageClass() {
        long size = 12L * 1024 * 1024;
        when(destination.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("Content-Type", "text/plain"), Map.of(), "STANDARD_IA"));
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-1");
        when(destination.uploadPartCopy(any(), any(), any(), anyInt(), any(), any(), anyLong(), anyLong(), isNull()))
                .thenReturn("etag");

        copy(destination, true, new ObjectCopy("src", "a/big.bin", size, "dst", "b/big.bin"));

        ArgumentCaptor<ObjectAttributes> attributes = ArgumentCaptor.forClass(ObjectAttributes.class);
        verify(destination).createMultipartUpload(eq("dst"), eq("b/big.bin"), attributes.capture());
        assertThat(attributes.getValue().storageClass()).isEqualTo("STANDARD_IA");
    }

    @Test
    void aDestinationThatRejectsTheSourcesStorageClassOnAServerSideMultipartUploadFailsTheObject() {
        long size = 12L * 1024 * 1024;
        when(destination.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("Content-Type", "text/plain"), Map.of(), "GLACIER_IR"));
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenThrow(StorageException.service("InvalidStorageClass", 400, "unsupported storage class", null));

        assertThatThrownBy(() -> copy(destination, true, new ObjectCopy("src", "a/big.bin", size, "dst", "b/big.bin")))
                .isInstanceOf(StorageException.class);

        verify(destination, never())
                .uploadPartCopy(any(), any(), any(), anyInt(), any(), any(), anyLong(), anyLong(), any());
    }

    @Test
    void smallObjectAcrossConnectionsIsStreamedInOnePutCarryingItsContentTypeAndMetadata() {
        byte[] body = "hello".getBytes();
        when(source.getObject(eq("src"), eq("a/one.txt"), isNull()))
                .thenReturn(new StoredObjectContent(new ByteArrayInputStream(body), body.length));

        boolean serverSide = copy(source, false, new ObjectCopy("src", "a/one.txt", body.length, "dst", "b/one.txt"));

        assertThat(serverSide).isFalse();
        ArgumentCaptor<ObjectAttributes> attributes = ArgumentCaptor.forClass(ObjectAttributes.class);
        verify(destination).putObject(eq("dst"), eq("b/one.txt"), any(), attributes.capture(), eq((long) body.length));
        assertThat(attributes.getValue().contentType()).isEqualTo("text/plain");
        assertThat(attributes.getValue().userMetadata()).containsEntry("origin", "unit");
        assertThat(attributes.getValue().storageClass()).isNull();
    }

    /** Finding 1: a streamed put is always cross-connection, possibly a different provider with no
     *  such class, so it never carries one — whatever the source reports. */
    @Test
    void aStreamedPutNeverCarriesTheSourcesStorageClassAcrossConnections() {
        byte[] body = "hello".getBytes();
        when(source.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("Content-Type", "text/plain"), Map.of(), "STANDARD_IA"));
        when(source.getObject(eq("src"), eq("a/one.txt"), isNull()))
                .thenReturn(new StoredObjectContent(new ByteArrayInputStream(body), body.length));

        copy(source, false, new ObjectCopy("src", "a/one.txt", body.length, "dst", "b/one.txt"));

        ArgumentCaptor<ObjectAttributes> attributes = ArgumentCaptor.forClass(ObjectAttributes.class);
        verify(destination).putObject(eq("dst"), eq("b/one.txt"), any(), attributes.capture(), eq((long) body.length));
        assertThat(attributes.getValue().storageClass()).isNull();
    }

    @Test
    void streamedObjectCarriesEveryHeaderTheSourceHadNotOnlyItsContentType() {
        byte[] body = "hello".getBytes();
        when(source.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(
                        Map.of(
                                "Content-Type", "text/plain",
                                "Content-Encoding", "gzip",
                                "Content-Language", "en-GB",
                                "Cache-Control", "max-age=60",
                                "Content-Disposition", "attachment; filename=one.txt"),
                        Map.of("origin", "unit"),
                        "STANDARD"));
        when(source.getObject(eq("src"), eq("a/one.txt"), isNull()))
                .thenReturn(new StoredObjectContent(new ByteArrayInputStream(body), body.length));

        copy(source, false, new ObjectCopy("src", "a/one.txt", body.length, "dst", "b/one.txt"));

        ArgumentCaptor<ObjectAttributes> attributes = ArgumentCaptor.forClass(ObjectAttributes.class);
        verify(destination).putObject(eq("dst"), eq("b/one.txt"), any(), attributes.capture(), eq((long) body.length));
        ObjectAttributes written = attributes.getValue();
        assertThat(written.contentEncoding()).isEqualTo("gzip");
        assertThat(written.contentLanguage()).isEqualTo("en-GB");
        assertThat(written.cacheControl()).isEqualTo("max-age=60");
        assertThat(written.contentDisposition()).isEqualTo("attachment; filename=one.txt");
    }

    @Test
    void largeObjectAcrossConnectionsIsStreamedPartByPartAndCarriesItsMetadata() {
        long size = 12L * 1024 * 1024;
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-2");
        when(destination.uploadPart(eq("dst"), eq("b/big.bin"), eq("u-2"), anyInt(), any()))
                .thenReturn("etag");
        when(source.getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), isNull()))
                .thenAnswer(call -> {
                    long length = (long) call.getArgument(3) - (long) call.getArgument(2) + 1;
                    return new StoredObjectContent(new ByteArrayInputStream(new byte[(int) length]), length);
                });

        boolean serverSide = copy(source, false, new ObjectCopy("src", "a/big.bin", size, "dst", "b/big.bin"));

        assertThat(serverSide).isFalse();
        // 12 MiB at a 5 MiB part size: 5 + 5 + 2.
        verify(destination, times(3)).uploadPart(eq("dst"), eq("b/big.bin"), eq("u-2"), anyInt(), any());
        verify(destination).completeMultipartUpload(eq("dst"), eq("b/big.bin"), eq("u-2"), any());
        assertThat(checkpoint.parts).hasSize(3);

        ArgumentCaptor<ObjectAttributes> attributes = ArgumentCaptor.forClass(ObjectAttributes.class);
        verify(destination).createMultipartUpload(eq("dst"), eq("b/big.bin"), attributes.capture());
        assertThat(attributes.getValue().contentType()).isEqualTo("text/plain");
        assertThat(attributes.getValue().userMetadata()).containsEntry("origin", "unit");
        assertThat(attributes.getValue().cacheControl()).isEqualTo("max-age=60");
        // Finding 1: cross-connection, so never a storage class, whatever the source reports.
        assertThat(attributes.getValue().storageClass()).isNull();

        ArgumentCaptor<Long> firstBytes = ArgumentCaptor.forClass(Long.class);
        ArgumentCaptor<Long> lastBytes = ArgumentCaptor.forClass(Long.class);
        verify(source, times(3))
                .getObjectRange(eq("src"), eq("a/big.bin"), firstBytes.capture(), lastBytes.capture(), isNull());
        assertThat(firstBytes.getAllValues()).containsExactly(0L, 5242880L, 10485760L);
        assertThat(lastBytes.getAllValues()).containsExactly(5242879L, 10485759L, 12582911L);
    }

    @Test
    void partSizeGrowsSoAHugeObjectStaysUnderTheTenThousandPartCeiling() {
        long size = 400L * 1024 * 1024 * 1024;
        when(destination.createMultipartUpload(eq("dst"), eq("b/huge.bin"), any()))
                .thenReturn("u-4");
        when(destination.uploadPartCopy(
                        eq("dst"), eq("b/huge.bin"), eq("u-4"), anyInt(), any(), any(), anyLong(), anyLong(), any()))
                .thenReturn("etag");

        copy(destination, true, new ObjectCopy("src", "a/huge.bin", size, "dst", "b/huge.bin"));

        ArgumentCaptor<Integer> partNumbers = ArgumentCaptor.forClass(Integer.class);
        verify(destination, atLeastOnce())
                .uploadPartCopy(any(), any(), any(), partNumbers.capture(), any(), any(), anyLong(), anyLong(), any());
        assertThat(partNumbers.getAllValues()).hasSizeLessThanOrEqualTo(10_000);
    }

    @Test
    void objectPastTheMaxPartSizeCeilingIsRefusedRatherThanAllocatingAnEnormousBuffer() {
        long size = 700L * 1024 * 1024 * 1024; // needs a part over the default 64 MiB max at 10,000 parts

        assertThatThrownBy(() -> copy(source, false, new ObjectCopy("src", "a/huge.bin", size, "dst", "b/huge.bin")))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining(String.valueOf(size))
                .hasMessageContaining("10000");

        verify(destination, never()).createMultipartUpload(any(), any(), any());
    }

    @Test
    void streamedObjectPastItsOwnCeilingNamesTheStreamedLimitInTheRefusal() {
        long size = 700L * 1024 * 1024 * 1024; // over the streamed path's 625 GiB ceiling
        long streamedMaxObjectSize = 64L * 1024 * 1024 * 10_000; // 625 GiB, at the default maxPartSizeBytes

        assertThatThrownBy(() -> copy(source, false, new ObjectCopy("src", "a/huge.bin", size, "dst", "b/huge.bin")))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining(String.valueOf(size))
                .hasMessageContaining(String.valueOf(streamedMaxObjectSize))
                .hasMessageContaining("streamed");

        verify(destination, never()).createMultipartUpload(any(), any(), any());
    }

    @Test
    void objectWellAboveTheStreamedCeilingIsStillCopiedServerSideInParts() {
        // Well above the streamed path's 625 GiB ceiling (64 MiB max part * 10,000 parts), but far
        // under the server-side path's ~48.8 TiB one (S3's 5 GiB max part * 10,000 parts) — the
        // server-side path allocates no buffer, so a memory-driven ceiling must not apply to it.
        long size = 700L * 1024 * 1024 * 1024;
        when(destination.createMultipartUpload(eq("dst"), eq("b/vast.bin"), any()))
                .thenReturn("u-7");
        when(destination.uploadPartCopy(
                        eq("dst"), eq("b/vast.bin"), eq("u-7"), anyInt(), any(), any(), anyLong(), anyLong(), any()))
                .thenReturn("etag");

        boolean serverSide = copy(destination, true, new ObjectCopy("src", "a/vast.bin", size, "dst", "b/vast.bin"));

        assertThat(serverSide).isTrue();
        verify(destination, atLeastOnce())
                .uploadPartCopy(
                        eq("dst"), eq("b/vast.bin"), eq("u-7"), anyInt(), any(), any(), anyLong(), anyLong(), any());
        verify(destination).completeMultipartUpload(eq("dst"), eq("b/vast.bin"), eq("u-7"), any());
        verify(destination, never()).uploadPart(any(), any(), any(), anyInt(), any());
    }

    @Test
    void aFailedPartLeavesTheUploadOpenWhenTheCallerDoesNotAbandonIt() {
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-3");
        when(source.getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), isNull()))
                .thenThrow(new IllegalStateException("source gone"));
        checkpoint.abandon = false;

        assertThatThrownBy(() ->
                        copy(source, false, new ObjectCopy("src", "a/big.bin", 12L * 1024 * 1024, "dst", "b/big.bin")))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("source gone");

        // The point of checkpoints: an ordinary failure - a lost claim included - must not strand
        // the upload out of resumption's reach the way every failure used to.
        verify(destination, never()).abortMultipartUpload(any(), any(), any());
        verify(destination, never()).completeMultipartUpload(any(), any(), any(), any());
    }

    @Test
    void theCallerCanStillDiscardTheUploadWhenItDecidesTheFailureMeansNoResumeIsPossible() {
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-3");
        when(source.getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), isNull()))
                .thenThrow(new IllegalStateException("source gone"));
        checkpoint.abandon = true;

        assertThatThrownBy(() ->
                        copy(source, false, new ObjectCopy("src", "a/big.bin", 12L * 1024 * 1024, "dst", "b/big.bin")))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("source gone");

        verify(destination).abortMultipartUpload("dst", "b/big.bin", "u-3");
        verify(destination, never()).completeMultipartUpload(any(), any(), any(), any());
    }

    @Test
    void aPartThatDiesMidStreamIsLeftForALaterAttemptByDefault() {
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-5");
        InputStream droppedConnection = new InputStream() {
            @Override
            public int read() throws IOException {
                throw new IOException("connection reset");
            }
        };
        when(source.getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), isNull()))
                .thenReturn(new StoredObjectContent(droppedConnection, 5L * 1024 * 1024));
        checkpoint.abandon = false;

        assertThatThrownBy(() ->
                        copy(source, false, new ObjectCopy("src", "a/big.bin", 12L * 1024 * 1024, "dst", "b/big.bin")))
                .isInstanceOf(StorageException.class)
                .hasMessageContaining("reading part 1 of a/big.bin failed");

        verify(destination, never()).abortMultipartUpload(any(), any(), any());
        verify(destination, never()).completeMultipartUpload(any(), any(), any(), any());
    }

    /**
     * The read on an SDK stream can throw unchecked, not just {@link IOException}: an
     * {@code apiCallTimeout} abort or a cancellation both surface as {@code AbortedException}.
     * Before this was fixed, only {@code IOException} released the source stream, so this path
     * left it open on every occurrence — the worker's own timeout mechanism made this the likely
     * case, not the rare one.
     */
    @Test
    void aPartAbortedUncheckedStillReleasesTheSourceStream() {
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-5b");
        AbortableStream droppedConnection = new AbortableStream();
        when(source.getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), isNull()))
                .thenReturn(new StoredObjectContent(droppedConnection, 5L * 1024 * 1024));
        checkpoint.abandon = false;

        assertThatThrownBy(() ->
                        copy(source, false, new ObjectCopy("src", "a/big.bin", 12L * 1024 * 1024, "dst", "b/big.bin")))
                .isInstanceOf(AbortedException.class);

        assertThat(droppedConnection.aborted)
                .as("the source stream must be released even when the read throws unchecked")
                .isTrue();
        verify(destination, never()).abortMultipartUpload(any(), any(), any());
        verify(destination, never()).completeMultipartUpload(any(), any(), any(), any());
    }

    private static final class AbortableStream extends InputStream implements Abortable {
        boolean aborted;

        @Override
        public int read() {
            throw AbortedException.create("call timed out");
        }

        @Override
        public void abort() {
            aborted = true;
        }
    }

    @Test
    void anAbortThatFailsDoesNotMaskTheOriginalFailure() {
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-6");
        RuntimeException originalFailure = new IllegalStateException("source gone");
        when(source.getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), isNull()))
                .thenThrow(originalFailure);
        doThrow(new RuntimeException("abort also failed"))
                .when(destination)
                .abortMultipartUpload("dst", "b/big.bin", "u-6");
        checkpoint.abandon = true;

        assertThatThrownBy(() ->
                        copy(source, false, new ObjectCopy("src", "a/big.bin", 12L * 1024 * 1024, "dst", "b/big.bin")))
                .isSameAs(originalFailure);
    }

    @Test
    void everyServerSidePartIsPinnedToTheSameSourceRevisionReadBeforeTheFirstPart() {
        long size = 12L * 1024 * 1024;
        // Server-side eligible means source and destination are the same connection - copy(...)
        // below passes `destination` as both, so the metadata read that captures the ETag to pin
        // happens through the destination mock.
        when(destination.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"rev-1\""), Map.of(), null));
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-8");
        when(destination.uploadPartCopy(
                        any(), any(), any(), anyInt(), any(), any(), anyLong(), anyLong(), eq("\"rev-1\"")))
                .thenReturn("etag");

        copy(destination, true, new ObjectCopy("src", "a/big.bin", size, "dst", "b/big.bin"));

        // Not re-read per part: every one of the 3 parts must carry the exact ETag read once,
        // before the first part - a per-part re-read would only move the race, not close it.
        verify(destination, times(3))
                .uploadPartCopy(any(), any(), any(), anyInt(), any(), any(), anyLong(), anyLong(), eq("\"rev-1\""));
        assertThat(checkpoint.startedExpectedETag).isEqualTo("\"rev-1\"");
    }

    @Test
    void everyStreamedPartIsPinnedToTheSameSourceRevisionReadBeforeTheFirstPart() {
        long size = 12L * 1024 * 1024;
        when(source.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"rev-1\""), Map.of("origin", "unit"), null));
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-9");
        when(destination.uploadPart(eq("dst"), eq("b/big.bin"), eq("u-9"), anyInt(), any()))
                .thenReturn("etag");
        when(source.getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), eq("\"rev-1\"")))
                .thenAnswer(call -> {
                    long length = (long) call.getArgument(3) - (long) call.getArgument(2) + 1;
                    return new StoredObjectContent(new ByteArrayInputStream(new byte[(int) length]), length);
                });

        copy(source, false, new ObjectCopy("src", "a/big.bin", size, "dst", "b/big.bin"));

        verify(source, times(3)).getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), eq("\"rev-1\""));
    }

    @Test
    void aSourceOverwrittenMidMultipartFailsTheObjectRatherThanAssemblingMixedRevisions() {
        long size = 12L * 1024 * 1024;
        when(source.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"rev-1\""), Map.of(), null));
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-10");
        when(destination.uploadPart(eq("dst"), eq("b/big.bin"), eq("u-10"), anyInt(), any()))
                .thenReturn("etag");
        when(source.getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), eq("\"rev-1\"")))
                .thenAnswer(call -> {
                    long length = (long) call.getArgument(3) - (long) call.getArgument(2) + 1;
                    return new StoredObjectContent(new ByteArrayInputStream(new byte[(int) length]), length);
                })
                // Another client overwrote the source between the first and second part; the
                // provider's own If-Match precondition is what actually catches this in production -
                // this stands in for the 412 it would return.
                .thenThrow(StorageException.service("PreconditionFailed", 412, "ETag mismatch", null));

        assertThatThrownBy(() -> copy(source, false, new ObjectCopy("src", "a/big.bin", size, "dst", "b/big.bin")))
                .isInstanceOf(StorageException.class);

        verify(destination, never()).completeMultipartUpload(any(), any(), any(), any());
    }

    @Test
    void aSourceThatGrewBeforeThePinnedHeadIsStreamedCompletelyNotTruncatedToTheEnumeratedSize() {
        // Enumerated at 9 MiB - already over the 5 MiB part-size threshold, so this selects
        // multipart either way - but by the time the pinning HEAD runs the source has grown to
        // 12 MiB. Every conditional part still succeeds, since each reads well within the larger
        // pinned revision; ranging over the stale 9 MiB would stop one part early and publish a
        // destination truncated by 3 MiB with no error at all.
        long enumeratedSize = 9L * 1024 * 1024;
        long actualSize = 12L * 1024 * 1024;
        when(source.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"rev-1\"", "Content-Length", actualSize), Map.of(), null));
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-14");
        when(destination.uploadPart(eq("dst"), eq("b/big.bin"), eq("u-14"), anyInt(), any()))
                .thenReturn("etag");
        when(source.getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), eq("\"rev-1\"")))
                .thenAnswer(call -> {
                    long length = (long) call.getArgument(3) - (long) call.getArgument(2) + 1;
                    return new StoredObjectContent(new ByteArrayInputStream(new byte[(int) length]), length);
                });

        copy(source, false, new ObjectCopy("src", "a/big.bin", enumeratedSize, "dst", "b/big.bin"));

        ArgumentCaptor<byte[]> uploaded = ArgumentCaptor.forClass(byte[].class);
        verify(destination, times(3)).uploadPart(eq("dst"), eq("b/big.bin"), eq("u-14"), anyInt(), uploaded.capture());
        long totalUploaded = uploaded.getAllValues().stream()
                .mapToLong(bytes -> bytes.length)
                .sum();
        assertThat(totalUploaded).isEqualTo(actualSize);
    }

    @Test
    void aSourceThatGrewBeforeThePinnedHeadIsCopiedCompletelyOnTheServerSidePathToo() {
        long enumeratedSize = 9L * 1024 * 1024;
        long actualSize = 12L * 1024 * 1024;
        // Server-side eligible: source and destination are the same connection, so the metadata
        // read happens through the destination mock, as in the pinning test above.
        when(destination.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"rev-1\"", "Content-Length", actualSize), Map.of(), null));
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-15");
        when(destination.uploadPartCopy(
                        any(), any(), any(), anyInt(), any(), any(), anyLong(), anyLong(), eq("\"rev-1\"")))
                .thenReturn("etag");

        copy(destination, true, new ObjectCopy("src", "a/big.bin", enumeratedSize, "dst", "b/big.bin"));

        ArgumentCaptor<Long> lastBytes = ArgumentCaptor.forClass(Long.class);
        verify(destination, times(3))
                .uploadPartCopy(
                        any(), any(), any(), anyInt(), any(), any(), anyLong(), lastBytes.capture(), eq("\"rev-1\""));
        assertThat(lastBytes.getAllValues()).last().isEqualTo(actualSize - 1);
    }

    // --- Finding 4: which path is taken is decided from the current size, not the stale enumerated
    // one ------------------------------------------------------------------------------------------

    /** The enumerated size is well under {@code serverSideCopyLimitBytes} (8 MiB), so a decision made
     *  from it would take the single-shot {@code copyObject} call; the current, fresh-HEAD size has
     *  grown past it, so multipart is what must actually run. */
    @Test
    void aSourceGrownPastTheServerSideCutoffSinceEnumerationGoesMultipartRatherThanASingleCall() {
        long enumeratedSize = 512;
        long currentSize = 12L * 1024 * 1024;
        when(destination.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("Content-Length", currentSize), Map.of(), null));
        when(destination.createMultipartUpload(eq("dst"), eq("b/one.txt"), any()))
                .thenReturn("u-grown");
        when(destination.uploadPartCopy(any(), any(), any(), anyInt(), any(), any(), anyLong(), anyLong(), any()))
                .thenReturn("etag");

        boolean serverSide =
                copy(destination, true, new ObjectCopy("src", "a/one.txt", enumeratedSize, "dst", "b/one.txt"));

        assertThat(serverSide).isTrue();
        verify(destination, never()).copyObject(any(), any(), any(), any(), any(), any());
        verify(destination).createMultipartUpload(eq("dst"), eq("b/one.txt"), any());
    }

    /** The reverse: enumerated over the cutoff, but the current size the fresh HEAD reports is at or
     *  under it - the single-shot call is what must run, not multipart sized for the stale figure. */
    @Test
    void aSourceShrunkBelowTheServerSideCutoffSinceEnumerationTakesTheSingleCallRatherThanMultipart() {
        long enumeratedSize = 12L * 1024 * 1024;
        long currentSize = 512;
        when(destination.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("Content-Length", currentSize), Map.of(), "STANDARD"));
        when(destination.copyObject("src", "a/one.txt", "dst", "b/one.txt", "STANDARD", null))
                .thenReturn(new Date());

        boolean serverSide =
                copy(destination, true, new ObjectCopy("src", "a/one.txt", enumeratedSize, "dst", "b/one.txt"));

        assertThat(serverSide).isTrue();
        verify(destination).copyObject("src", "a/one.txt", "dst", "b/one.txt", "STANDARD", null);
        verify(destination, never()).createMultipartUpload(any(), any(), any());
    }

    /** Same defect, cross-connection: the streamed single-PUT cutoff ({@code partSizeBytes}, 5 MiB in
     *  this test) must also read the current size, or a source that grew past it since enumeration
     *  would be handed to a single {@code putObject} sized for the smaller, stale figure. */
    @Test
    void aSourceGrownPastThePartSizeCutoffSinceEnumerationStreamsMultipartRatherThanASinglePut() {
        long enumeratedSize = 100;
        long currentSize = 12L * 1024 * 1024;
        when(source.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("Content-Length", currentSize), Map.of(), null));
        when(destination.createMultipartUpload(eq("dst"), eq("b/one.txt"), any()))
                .thenReturn("u-grown2");
        when(destination.uploadPart(eq("dst"), eq("b/one.txt"), eq("u-grown2"), anyInt(), any()))
                .thenReturn("etag");
        when(source.getObjectRange(eq("src"), eq("a/one.txt"), anyLong(), anyLong(), isNull()))
                .thenAnswer(call -> {
                    long length = (long) call.getArgument(3) - (long) call.getArgument(2) + 1;
                    return new StoredObjectContent(new ByteArrayInputStream(new byte[(int) length]), length);
                });

        boolean serverSide =
                copy(source, false, new ObjectCopy("src", "a/one.txt", enumeratedSize, "dst", "b/one.txt"));

        assertThat(serverSide).isFalse();
        verify(destination, never()).putObject(any(), any(), any(), any(ObjectAttributes.class), anyLong());
        verify(destination, atLeastOnce()).uploadPart(eq("dst"), eq("b/one.txt"), eq("u-grown2"), anyInt(), any());
    }

    @Test
    void theWholeObjectReadIsPinnedToTheSameSourceRevisionTheMetadataHeadSaw() {
        byte[] body = "hello".getBytes();
        when(source.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"rev-1\""), Map.of(), null));
        when(source.getObject(eq("src"), eq("a/one.txt"), eq("\"rev-1\"")))
                .thenReturn(new StoredObjectContent(new ByteArrayInputStream(body), body.length));

        copy(source, false, new ObjectCopy("src", "a/one.txt", body.length, "dst", "b/one.txt"));

        verify(source).getObject("src", "a/one.txt", "\"rev-1\"");
    }

    @Test
    void aSourceReplacedBetweenTheMetadataHeadAndTheWholeObjectReadFailsRatherThanProducingAHybrid() {
        // The metadata HEAD reads one revision's content type and user metadata; if the GET that
        // follows read a replacement instead, the destination would carry the new bytes and length
        // alongside the old attributes - a hybrid object no single request failed on. The provider's
        // own If-Match precondition is what actually catches this in production; this stands in for
        // the failure it would return.
        when(source.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"rev-1\""), Map.of("origin", "unit"), null));
        when(source.getObject(eq("src"), eq("a/one.txt"), eq("\"rev-1\"")))
                .thenThrow(StorageException.service("PreconditionFailed", 412, "ETag mismatch", null));

        assertThatThrownBy(() -> copy(source, false, new ObjectCopy("src", "a/one.txt", 5, "dst", "b/one.txt")))
                .isInstanceOf(StorageException.class);

        verify(destination, never()).putObject(any(), any(), any(), any(ObjectAttributes.class), anyLong());
    }

    // --- Resumption ---------------------------------------------------------------------

    /** What {@code attributesOf} derives from a metadata HEAD with no headers beyond an ETag - the
     *  shape every resumption test below reads from {@code source.getObjectMetadata}, so a
     *  checkpoint built with this exact value is one {@link ObjectMover} will treat as unchanged. */
    private static final ObjectAttributes DEFAULT_ATTRIBUTES =
            new ObjectAttributes("application/octet-stream", null, null, null, null, Map.of());

    @Test
    void resumingAValidCheckpointSkipsAlreadyLandedPartsAndDoesNotOpenANewUpload() {
        long size = 12L * 1024 * 1024;
        when(source.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"rev-1\""), Map.of(), null));
        when(destination.listParts("dst", "b/big.bin", "u-existing"))
                .thenReturn(List.of(new UploadedPart(1, "e1", 5L * 1024 * 1024)));
        when(destination.uploadPart(eq("dst"), eq("b/big.bin"), eq("u-existing"), anyInt(), any()))
                .thenAnswer(call -> "e" + (int) call.getArgument(3));
        when(source.getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), eq("\"rev-1\"")))
                .thenAnswer(call -> {
                    long length = (long) call.getArgument(3) - (long) call.getArgument(2) + 1;
                    return new StoredObjectContent(new ByteArrayInputStream(new byte[(int) length]), length);
                });
        ObjectMover.UploadCheckpoint resumeFrom = new ObjectMover.UploadCheckpoint(
                "u-existing", 5L * 1024 * 1024, "\"rev-1\"", DEFAULT_ATTRIBUTES, List.of(new MultipartPart(1, "e1")));

        copy(source, false, new ObjectCopy("src", "a/big.bin", size, "dst", "b/big.bin"), resumeFrom);

        verify(destination, never()).createMultipartUpload(any(), any(), any());
        // Part 1 already landed - only parts 2 and 3 are actually uploaded.
        verify(destination, times(2)).uploadPart(eq("dst"), eq("b/big.bin"), eq("u-existing"), anyInt(), any());
        // The exact manifest, not any() - dropping the part ListParts found already landed would
        // truncate the destination, and a loose assertion here would not notice.
        ArgumentCaptor<List<MultipartPart>> completedParts = ArgumentCaptor.forClass(List.class);
        verify(destination)
                .completeMultipartUpload(eq("dst"), eq("b/big.bin"), eq("u-existing"), completedParts.capture());
        assertThat(completedParts.getValue())
                .containsExactly(new MultipartPart(1, "e1"), new MultipartPart(2, "e2"), new MultipartPart(3, "e3"));
        assertThat(checkpoint.startedCalls)
                .as("a resumed upload is never reported as newly started")
                .isZero();
        assertThat(checkpoint.resumedCalls).isEqualTo(1);
        assertThat(checkpoint.resumedParts)
                .extracting(MultipartPart::partNumber)
                .containsExactly(1);
        assertThat(checkpoint.parts).extracting(MultipartPart::partNumber).containsExactly(2, 3);
    }

    @Test
    void aCheckpointWhoseSourceRevisionMovedIsAbortedAndReplacedByAFreshUpload() {
        long size = 12L * 1024 * 1024;
        when(source.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"rev-2\""), Map.of(), null));
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-fresh");
        when(destination.uploadPart(eq("dst"), eq("b/big.bin"), eq("u-fresh"), anyInt(), any()))
                .thenReturn("etag");
        when(source.getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), eq("\"rev-2\"")))
                .thenAnswer(call -> {
                    long length = (long) call.getArgument(3) - (long) call.getArgument(2) + 1;
                    return new StoredObjectContent(new ByteArrayInputStream(new byte[(int) length]), length);
                });
        ObjectMover.UploadCheckpoint staleRevision = new ObjectMover.UploadCheckpoint(
                "u-stale", 5L * 1024 * 1024, "\"rev-1\"", DEFAULT_ATTRIBUTES, List.of(new MultipartPart(1, "e1")));
        // Finding 3: only NoSuchUpload confirms the upload is gone; a bare successful return would
        // not be enough to let this attempt overwrite the checkpoint with the fresh upload below.
        Mockito.doThrow(StorageException.service("NoSuchUpload", 404, "no such upload", null))
                .when(destination)
                .abortMultipartUpload("dst", "b/big.bin", "u-stale");

        copy(source, false, new ObjectCopy("src", "a/big.bin", size, "dst", "b/big.bin"), staleRevision);

        verify(destination).abortMultipartUpload("dst", "b/big.bin", "u-stale");
        verify(destination).createMultipartUpload(eq("dst"), eq("b/big.bin"), any());
        verify(destination, times(3)).uploadPart(eq("dst"), eq("b/big.bin"), eq("u-fresh"), anyInt(), any());
        verify(destination, never()).listParts(any(), any(), eq("u-stale"));
        assertThat(checkpoint.startedUploadId).isEqualTo("u-fresh");
        assertThat(checkpoint.parts).hasSize(3);
        // Confirmed gone via NoSuchUpload, so nothing needs carrying forward for cleanup to find.
        assertThat(checkpoint.startedAbandonedUploadIds).isEmpty();
    }

    @Test
    void aCheckpointWithAChangedPartSizeIsAbortedAndReplacedByAFreshUpload() {
        long size = 12L * 1024 * 1024;
        when(source.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"rev-1\""), Map.of(), null));
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-fresh");
        when(destination.uploadPart(eq("dst"), eq("b/big.bin"), eq("u-fresh"), anyInt(), any()))
                .thenReturn("etag");
        when(source.getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), eq("\"rev-1\"")))
                .thenAnswer(call -> {
                    long length = (long) call.getArgument(3) - (long) call.getArgument(2) + 1;
                    return new StoredObjectContent(new ByteArrayInputStream(new byte[(int) length]), length);
                });
        // Same revision, but a different part size than transfer.worker.part-size-bytes would now
        // compute - as if the worker's configuration changed between attempts.
        ObjectMover.UploadCheckpoint mismatchedPartSize = new ObjectMover.UploadCheckpoint(
                "u-stale", 6L * 1024 * 1024, "\"rev-1\"", DEFAULT_ATTRIBUTES, List.of());
        // Not stubbed to throw NoSuchUpload: the abort below merely returns, which is not proof the
        // upload is gone (finding 3) - the fresh upload must still proceed, carrying the old id
        // forward rather than losing it.

        copy(source, false, new ObjectCopy("src", "a/big.bin", size, "dst", "b/big.bin"), mismatchedPartSize);

        verify(destination).abortMultipartUpload("dst", "b/big.bin", "u-stale");
        verify(destination).createMultipartUpload(eq("dst"), eq("b/big.bin"), any());
        assertThat(checkpoint.startedAbandonedUploadIds).containsExactly("u-stale");
    }

    @Test
    void aStaleCheckpointWhoseAbortFailsIsKeptRatherThanReplacedByAFreshUpload() {
        long size = 12L * 1024 * 1024;
        when(source.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"rev-2\""), Map.of(), null));
        Mockito.doThrow(StorageException.client(true, "503 slow down", null))
                .when(destination)
                .abortMultipartUpload("dst", "b/big.bin", "u-stale");
        ObjectMover.UploadCheckpoint stale = new ObjectMover.UploadCheckpoint(
                "u-stale", 16L * 1024 * 1024, "\"rev-1\"", DEFAULT_ATTRIBUTES, List.of());

        // Opening a fresh upload would overwrite the checkpoint, and with it the only record naming
        // an upload that is still open - nothing could abort it afterwards and its parts would bill
        // indefinitely. Failing the object keeps the row for the job's terminal cleanup.
        assertThatThrownBy(
                        () -> copy(source, false, new ObjectCopy("src", "a/big.bin", size, "dst", "b/big.bin"), stale))
                .isInstanceOf(StorageException.class);
        verify(destination, never()).createMultipartUpload(any(), any(), any());
    }

    /**
     * Finding 3: an abort that merely returns is not proof the upload is gone either - a part
     * already on the wire when it ran can still land afterward and reopen it (see the design note).
     * Unlike a genuine abort failure above, this must not fail the object: doing so would only trade
     * a leaked upload for a lost one. The fresh upload proceeds, and the old id travels with it into
     * the new checkpoint row so a later terminal cleanup can still find and re-abort it.
     */
    @Test
    void aStaleCheckpointWhoseAbortOnlyMerelySucceedsStillProceedsAndRecordsTheOldId() {
        long size = 12L * 1024 * 1024;
        when(source.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"rev-2\""), Map.of(), null));
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-fresh");
        when(destination.uploadPart(eq("dst"), eq("b/big.bin"), eq("u-fresh"), anyInt(), any()))
                .thenReturn("etag");
        when(source.getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), eq("\"rev-2\"")))
                .thenAnswer(call -> {
                    long length = (long) call.getArgument(3) - (long) call.getArgument(2) + 1;
                    return new StoredObjectContent(new ByteArrayInputStream(new byte[(int) length]), length);
                });
        ObjectMover.UploadCheckpoint stale = new ObjectMover.UploadCheckpoint(
                "u-stale", 16L * 1024 * 1024, "\"rev-1\"", DEFAULT_ATTRIBUTES, List.of());

        copy(source, false, new ObjectCopy("src", "a/big.bin", size, "dst", "b/big.bin"), stale);

        verify(destination).abortMultipartUpload("dst", "b/big.bin", "u-stale");
        verify(destination).createMultipartUpload(eq("dst"), eq("b/big.bin"), any());
        assertThat(checkpoint.startedUploadId).isEqualTo("u-fresh");
        assertThat(checkpoint.startedAbandonedUploadIds).containsExactly("u-stale");
    }

    @Test
    void aCheckpointWhoseAttributesNoLongerMatchIsAbortedAndReplacedByAFreshUpload() {
        long size = 12L * 1024 * 1024;
        when(source.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"rev-1\"", "Cache-Control", "no-store"), Map.of(), null));
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-fresh");
        when(destination.uploadPart(eq("dst"), eq("b/big.bin"), eq("u-fresh"), anyInt(), any()))
                .thenReturn("etag");
        when(source.getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), eq("\"rev-1\"")))
                .thenAnswer(call -> {
                    long length = (long) call.getArgument(3) - (long) call.getArgument(2) + 1;
                    return new StoredObjectContent(new ByteArrayInputStream(new byte[(int) length]), length);
                });
        // Same bytes, same part size: a metadata-only replacement leaves the ETag untouched, so the
        // ETag pin alone cannot tell this upload it would publish under the metadata the first
        // attempt captured. Resuming it would land current bytes with stale attributes - and on a
        // MOVE the source is deleted afterwards, so the newer metadata would be gone for good.
        ObjectMover.UploadCheckpoint staleAttributes = new ObjectMover.UploadCheckpoint(
                "u-stale", 16L * 1024 * 1024, "\"rev-1\"", DEFAULT_ATTRIBUTES, List.of());
        // Not stubbed to throw NoSuchUpload: a bare successful abort still lets the fresh upload
        // proceed (finding 3), carrying the old id forward instead of losing it.

        copy(source, false, new ObjectCopy("src", "a/big.bin", size, "dst", "b/big.bin"), staleAttributes);

        verify(destination).abortMultipartUpload("dst", "b/big.bin", "u-stale");
        verify(destination).createMultipartUpload(eq("dst"), eq("b/big.bin"), any());
        assertThat(checkpoint.startedAbandonedUploadIds).containsExactly("u-stale");
    }

    /** A class moved by a lifecycle transition still invalidates a resume — see the design note for
     *  why this differs from {@code TransferRunner#sameRevision}'s own pre-delete check. Same-
     *  connection only (finding 1): that is the one route whose checkpoint ever carries a class. */
    @Test
    void aCheckpointWhoseStorageClassNoLongerMatchesIsAbortedAndReplacedByAFreshUpload() {
        long size = 12L * 1024 * 1024;
        when(destination.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"rev-1\""), Map.of(), "GLACIER_IR"));
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-fresh");
        when(destination.uploadPartCopy(
                        any(), any(), any(), anyInt(), any(), any(), anyLong(), anyLong(), eq("\"rev-1\"")))
                .thenReturn("etag");
        // Same revision, same part size: only the storage class moved since the checkpoint opened.
        ObjectMover.UploadCheckpoint staleClass = new ObjectMover.UploadCheckpoint(
                "u-stale", 5L * 1024 * 1024, "\"rev-1\"", DEFAULT_ATTRIBUTES, List.of(new MultipartPart(1, "e1")));
        // Not stubbed to throw NoSuchUpload: a bare successful abort still lets the fresh upload
        // proceed (finding 3), carrying the old id forward instead of losing it.

        copy(destination, true, new ObjectCopy("src", "a/big.bin", size, "dst", "b/big.bin"), staleClass);

        verify(destination).abortMultipartUpload("dst", "b/big.bin", "u-stale");
        verify(destination).createMultipartUpload(eq("dst"), eq("b/big.bin"), any());
        assertThat(checkpoint.startedAttributes.storageClass()).isEqualTo("GLACIER_IR");
        assertThat(checkpoint.startedAbandonedUploadIds).containsExactly("u-stale");
    }

    @Test
    void aCheckpointTheProviderNoLongerHasOpenStartsAFreshUploadRatherThanFailing() {
        long size = 12L * 1024 * 1024;
        when(source.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"rev-1\""), Map.of(), null));
        when(destination.listParts("dst", "b/big.bin", "u-gone"))
                .thenThrow(StorageException.service("NoSuchUpload", 404, "gone", null));
        when(destination.createMultipartUpload(eq("dst"), eq("b/big.bin"), any()))
                .thenReturn("u-fresh");
        when(destination.uploadPart(eq("dst"), eq("b/big.bin"), eq("u-fresh"), anyInt(), any()))
                .thenReturn("etag");
        when(source.getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), eq("\"rev-1\"")))
                .thenAnswer(call -> {
                    long length = (long) call.getArgument(3) - (long) call.getArgument(2) + 1;
                    return new StoredObjectContent(new ByteArrayInputStream(new byte[(int) length]), length);
                });
        ObjectMover.UploadCheckpoint checkpointForGoneUpload = new ObjectMover.UploadCheckpoint(
                "u-gone", 5L * 1024 * 1024, "\"rev-1\"", DEFAULT_ATTRIBUTES, List.of(new MultipartPart(1, "e1")));

        copy(source, false, new ObjectCopy("src", "a/big.bin", size, "dst", "b/big.bin"), checkpointForGoneUpload);

        // Never aborted: the provider already says it is gone, so there is nothing to discard.
        verify(destination, never()).abortMultipartUpload(any(), any(), any());
        verify(destination).createMultipartUpload(eq("dst"), eq("b/big.bin"), any());
        assertThat(checkpoint.startedUploadId).isEqualTo("u-fresh");
    }
}
