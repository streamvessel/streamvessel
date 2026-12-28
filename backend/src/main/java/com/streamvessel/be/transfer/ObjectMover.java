package com.streamvessel.be.transfer;

import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.MultipartRules;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import com.streamvessel.be.service.storage.UploadedPart;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * Moves one object by the cheapest path available to it. The two multipart paths differ only in
 * where a part's bytes come from — the provider itself, or a ranged read through this process — so
 * they share one driver.
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class ObjectMover {

    private final TransferProperties properties;

    /**
     * What an earlier attempt left open for one object. {@code resumeIfPossible} continues it only
     * when part size, ETag and attributes all match this attempt's own.
     *
     * @param partSize the size parts already sent were cut to
     * @param expectedETag the source revision every part is pinned to; null can never be resumed
     * @param attributes what the upload was opened with. Compared too, because a metadata-only
     *     replacement of the source keeps its ETag.
     * @param abandonedUploadIds earlier uploads for this key that were aborted but not confirmed
     *     gone, carried along so terminal cleanup can abort them again
     */
    public record UploadCheckpoint(
            String uploadId,
            long partSize,
            String expectedETag,
            ObjectAttributes attributes,
            List<MultipartPart> completedParts,
            List<String> abandonedUploadIds) {

        public UploadCheckpoint {
            abandonedUploadIds = abandonedUploadIds == null ? List.of() : abandonedUploadIds;
        }

        /** With no abandoned uploads. */
        public UploadCheckpoint(
                String uploadId,
                long partSize,
                String expectedETag,
                ObjectAttributes attributes,
                List<MultipartPart> completedParts) {
            this(uploadId, partSize, expectedETag, attributes, completedParts, List.of());
        }
    }

    /** Where a caller records a multipart upload's progress, so a later attempt can resume it. */
    public interface MultipartCheckpoint {
        /**
         * Called once, right after a new upload opens and before any part runs.
         *
         * @param abandonedUploadIds uploads this one replaces that were not confirmed gone; the
         *     caller's row must keep naming them
         */
        void uploadStarted(
                String uploadId,
                long partSize,
                String expectedETag,
                ObjectAttributes attributes,
                List<String> abandonedUploadIds);

        /**
         * Called once instead of {@link #uploadStarted} when an earlier upload is continued. {@code
         * confirmedParts} is the provider's own list and replaces the caller's, which can be one
         * part behind.
         */
        void resumed(List<MultipartPart> confirmedParts);

        /** Called after each part is confirmed to have landed on the provider. */
        void partCompleted(MultipartPart part);

        /**
         * Called after each blocking call made before the first part. Each has its own timeout, but
         * several together can outlast the caller's heartbeat.
         */
        void blockingCallFinished();

        /**
         * Called when an upload is abandoned and the object goes on by a path that is not
         * multipart. The caller must still record the id: the abort does not prove the upload gone,
         * and nothing else names it.
         */
        void abandonedWithoutReplacement(String uploadId);

        /**
         * Whether this failure leaves the upload of no use, because the job was cancelled or the
         * source changed. False, for a lost claim too, keeps it for a later attempt to resume.
         */
        boolean abandonOn(RuntimeException failure);
    }

    /** The upload to use, the parts it already holds, and the abandoned ids its row must carry. */
    private record ResumedUpload(
            String uploadId,
            List<MultipartPart> completedParts,
            boolean alreadyCheckpointed,
            List<String> abandonedUploadIds) {}

    /**
     * @param serverSideEligible true when {@code source} and {@code destination} are one gateway on
     *     one connection
     * @param resumeFrom an earlier attempt's checkpoint for this object, or null to start fresh
     * @param knownSourceMeta the source's metadata if the caller already read it, or null to read
     *     it here
     * @return whether the provider moved the bytes itself
     */
    public boolean copy(
            StorageGateway source,
            StorageGateway destination,
            boolean serverSideEligible,
            ObjectCopy object,
            UploadCheckpoint resumeFrom,
            MultipartCheckpoint checkpoint,
            ObjectMeta knownSourceMeta) {
        boolean metaAlreadyFresh = knownSourceMeta != null;
        ObjectMeta meta = metaAlreadyFresh
                ? knownSourceMeta
                : source.getObjectMetadata(object.sourceBucket(), object.sourceKey());
        if (!metaAlreadyFresh) {
            checkpoint.blockingCallFinished();
        }
        // The size from the HEAD, not the listing's, which can be hours old: a source that grew
        // since would take a path too small for it.
        long currentSize = currentSizeOf(meta, object);

        if (serverSideEligible && currentSize <= properties.getServerSideCopyLimitBytes()) {
            if (abandonIfResuming(destination, object, resumeFrom, checkpoint)) {
                checkpoint.blockingCallFinished();
            }
            destination.copyObject(
                    object.sourceBucket(),
                    object.sourceKey(),
                    object.destinationBucket(),
                    object.destinationKey(),
                    meta.storageClass(),
                    meta.eTag());
            return true;
        }

        if (!serverSideEligible && currentSize <= properties.getPartSizeBytes()) {
            if (abandonIfResuming(destination, object, resumeFrom, checkpoint)) {
                checkpoint.blockingCallFinished();
            }
            streamWhole(source, destination, object, meta);
            return false;
        }
        multipart(source, destination, object, meta, serverSideEligible, resumeFrom, checkpoint);
        return serverSideEligible;
    }

    /** The backend's current size, or the listed one when it reports none. */
    private static long currentSizeOf(ObjectMeta meta, ObjectCopy object) {
        return meta.contentLength() != null ? meta.contentLength() : object.size();
    }

    /**
     * Aborts the upload a checkpoint names when this object no longer goes multipart. Its row is
     * cleared when the object succeeds, so nothing would name those parts again.
     *
     * @return whether an abort ran, so the caller knows a blocking call was made
     */
    private boolean abandonIfResuming(
            StorageGateway destination,
            ObjectCopy object,
            UploadCheckpoint resumeFrom,
            MultipartCheckpoint checkpoint) {
        if (resumeFrom == null) {
            return false;
        }
        log.info(
                "Transfer object {} no longer needs multipart; aborting upload {}",
                object.destinationKey(),
                resumeFrom.uploadId());
        switch (abortAndClassify(destination, object, resumeFrom.uploadId())) {
            case CONFIRMED_GONE -> {
                // Nothing to track: NoSuchUpload proves the upload gone.
            }
            case NOT_CONFIRMED ->
                // Not proof the upload is gone, but no reason to fail the object. The id is
                // recorded so terminal cleanup aborts it again.
                checkpoint.abandonedWithoutReplacement(resumeFrom.uploadId());
            case FAILED ->
                // The provider could not be reached, or refused the call, which would likely break
                // the next write too. Fails the object with its row intact.
                throw StorageException.client(
                        true,
                        "could not abort the no-longer-needed upload " + resumeFrom.uploadId() + " for "
                                + object.destinationKey() + "; leaving it for the job's terminal cleanup",
                        null);
        }
        return true;
    }

    /** Whether {@link #copy} would go multipart at this size. Must mirror its branching. */
    public boolean isMultipart(long size, boolean serverSideEligible) {
        return serverSideEligible
                ? size > properties.getServerSideCopyLimitBytes()
                : size > properties.getPartSizeBytes();
    }

    /**
     * The read is pinned to {@code meta}'s ETag. Without it, a replacement landing after the HEAD
     * would be written under the old object's attributes. A null ETag leaves the read
     * unconditioned.
     */
    private void streamWhole(StorageGateway source, StorageGateway destination, ObjectCopy object, ObjectMeta meta) {
        try (StoredObjectContent content = source.getObject(object.sourceBucket(), object.sourceKey(), meta.eTag())) {
            // No storage class: this path crosses connections, and the other provider may not have
            // it.
            destination.putObject(
                    object.destinationBucket(),
                    object.destinationKey(),
                    content.content(),
                    ObjectAttributes.of(meta, false),
                    content.contentLength());
        } catch (IOException failure) {
            throw StorageException.client(false, "streaming " + object.sourceKey() + " failed", failure);
        }
    }

    /**
     * Every part is pinned to {@code meta}'s ETag, so a source overwritten halfway fails a part
     * instead of giving an object made of two revisions. The ranges come from the same HEAD, never
     * from the listed size: a source that grew since would be cut short with no error.
     *
     * A failure discards the upload only when {@link MultipartCheckpoint#abandonOn} says so;
     * otherwise it stays for a later attempt to resume.
     */
    private void multipart(
            StorageGateway source,
            StorageGateway destination,
            ObjectCopy object,
            ObjectMeta meta,
            boolean serverSide,
            UploadCheckpoint resumeFrom,
            MultipartCheckpoint checkpoint) {
        long size = currentSizeOf(meta, object);
        long partSize = partSizeFor(size, serverSide);
        String expectedETag = meta.eTag();
        // Storage class is carried only server-side: another provider may not have it.
        ObjectAttributes attributes = ObjectAttributes.of(meta, serverSide);

        ResumedUpload resumed =
                resumeIfPossible(destination, object, attributes, resumeFrom, partSize, expectedETag, checkpoint);
        String uploadId = resumed.uploadId();
        List<MultipartPart> parts = new ArrayList<>(resumed.completedParts());
        requireContiguous(parts, object);
        try {
            // No blockingCallFinished here: uploadStarted and resumed each check the claim and
            // write.
            if (resumed.alreadyCheckpointed()) {
                checkpoint.resumed(parts);
            } else {
                try {
                    checkpoint.uploadStarted(
                            uploadId, partSize, expectedETag, attributes, resumed.abandonedUploadIds());
                } catch (RuntimeException identityNotRecorded) {
                    // No row names this upload, so nothing could abort it later. Abort it now,
                    // while it is empty.
                    abortAndClassify(destination, object, uploadId);
                    throw identityNotRecorded;
                }
            }
            int partNumber = parts.size() + 1;
            for (long offset = (long) parts.size() * partSize; offset < size; offset += partSize, partNumber++) {
                long last = Math.min(offset + partSize, size) - 1;
                String eTag = serverSide
                        ? destination.uploadPartCopy(
                                object.destinationBucket(),
                                object.destinationKey(),
                                uploadId,
                                partNumber,
                                object.sourceBucket(),
                                object.sourceKey(),
                                offset,
                                last,
                                expectedETag)
                        : streamOnePart(source, destination, object, uploadId, partNumber, offset, last, expectedETag);
                MultipartPart part = new MultipartPart(partNumber, eTag);
                parts.add(part);
                checkpoint.partCompleted(part);
            }
            destination.completeMultipartUpload(object.destinationBucket(), object.destinationKey(), uploadId, parts);
        } catch (RuntimeException failure) {
            if (checkpoint.abandonOn(failure)) {
                abortAndClassify(destination, object, uploadId);
            }
            throw failure;
        }
    }

    /**
     * Continues the checkpoint's upload if part size, ETag and attributes all match, and otherwise
     * aborts it and opens a new one: parts of two revisions or two part sizes cannot be mixed.
     * Storage class counts here, unlike in {@code TransferRunner#sameRevision}, because an upload
     * is tied to the class it was opened with.
     */
    private ResumedUpload resumeIfPossible(
            StorageGateway destination,
            ObjectCopy object,
            ObjectAttributes attributes,
            UploadCheckpoint resumeFrom,
            long partSize,
            String expectedETag,
            MultipartCheckpoint checkpoint) {
        if (resumeFrom == null) {
            return freshUpload(destination, object, attributes, List.of());
        }
        if (expectedETag == null
                || !expectedETag.equals(resumeFrom.expectedETag())
                || partSize != resumeFrom.partSize()
                || !attributes.equals(resumeFrom.attributes())) {
            log.info(
                    "Discarding upload {} for {}: the source revision, its attributes, or the part size no longer match what it was opened with",
                    resumeFrom.uploadId(),
                    object.destinationKey());
            List<String> abandonedUploadIds = resumeFrom.abandonedUploadIds();
            switch (abortAndClassify(destination, object, resumeFrom.uploadId())) {
                case CONFIRMED_GONE -> {
                    // Nothing to add: NoSuchUpload proves the upload gone.
                }
                case NOT_CONFIRMED ->
                    // Not proof the upload is gone. The new upload's row replaces the one naming
                    // it, so the id goes along.
                    abandonedUploadIds = withAdded(abandonedUploadIds, resumeFrom.uploadId());
                case FAILED ->
                    // The provider could not be reached, or refused the call, which would likely
                    // break the new upload too. Fails the object with its row intact.
                    throw StorageException.client(
                            true,
                            "could not abort the stale upload " + resumeFrom.uploadId() + " for "
                                    + object.destinationKey() + "; leaving it for a later attempt",
                            null);
            }
            // Between the abort and the create, which together can outlast the heartbeat. Nothing
            // is open yet, so stopping here leaks nothing.
            checkpoint.blockingCallFinished();
            return freshUpload(destination, object, attributes, abandonedUploadIds);
        }
        try {
            List<MultipartPart> landed = asParts(
                    destination.listParts(object.destinationBucket(), object.destinationKey(), resumeFrom.uploadId()));
            checkpoint.blockingCallFinished();
            return new ResumedUpload(resumeFrom.uploadId(), landed, true, resumeFrom.abandonedUploadIds());
        } catch (StorageException gone) {
            if (!gone.isNoSuchUpload()) {
                throw gone;
            }
            log.warn(
                    "Transfer upload {} for {} is no longer open at the provider; starting a new one",
                    resumeFrom.uploadId(),
                    object.destinationKey());
            // Same as after the abort above. This upload is confirmed gone, so it is not added to
            // the abandoned ids.
            checkpoint.blockingCallFinished();
            return freshUpload(destination, object, attributes, resumeFrom.abandonedUploadIds());
        }
    }

    private static List<String> withAdded(List<String> ids, String id) {
        if (ids.contains(id)) {
            return ids;
        }
        List<String> widened = new ArrayList<>(ids);
        widened.add(id);
        return List.copyOf(widened);
    }

    private ResumedUpload freshUpload(
            StorageGateway destination,
            ObjectCopy object,
            ObjectAttributes attributes,
            List<String> abandonedUploadIds) {
        String uploadId =
                destination.createMultipartUpload(object.destinationBucket(), object.destinationKey(), attributes);
        return new ResumedUpload(uploadId, List.of(), false, abandonedUploadIds);
    }

    /**
     * The resume offset is {@code parts.size() * partSize}, which is right only for parts 1..n with
     * no gap. Parts go up in order, so a gap should not happen, but it would publish an object
     * silently too short.
     */
    private static void requireContiguous(List<MultipartPart> parts, ObjectCopy object) {
        for (int i = 0; i < parts.size(); i++) {
            if (parts.get(i).partNumber() != i + 1) {
                throw StorageException.client(
                        false,
                        "resuming " + object.sourceKey() + " found part "
                                + parts.get(i).partNumber() + " where part " + (i + 1)
                                + " was expected; refusing to complete a partial object",
                        null);
            }
        }
    }

    private static List<MultipartPart> asParts(List<UploadedPart> landed) {
        return landed.stream()
                .map(p -> new MultipartPart(p.partNumber(), p.eTag()))
                .toList();
    }

    /**
     * Grows the part size so the object fits in S3's 10,000 parts. The streamed path holds a part
     * in memory, so {@code maxPartSizeBytes} caps it there; the server-side path holds nothing and
     * is capped by S3's own part limit. An object too large even so is refused.
     */
    private long partSizeFor(long objectSize, boolean serverSide) {
        long maxPartSize = serverSide ? MultipartRules.MAXIMUM_PART_BYTES : properties.getMaxPartSizeBytes();
        long partSize = MultipartRules.partSizeFor(objectSize, properties.getPartSizeBytes());
        if (partSize > maxPartSize) {
            long maxObjectSize = maxPartSize * MultipartRules.MAX_PART_NUMBER;
            throw new IllegalStateException("object is " + objectSize + " bytes, over the " + maxObjectSize
                    + " byte limit the " + (serverSide ? "server-side" : "streamed") + " path can move ("
                    + MultipartRules.MAX_PART_NUMBER + " parts at the " + maxPartSize + " byte max part size)");
        }
        return partSize;
    }

    /**
     * Never sneaky-throws: an IOException would slip past multipart's catch (RuntimeException), and
     * an upload that should be discarded would stay open and billed.
     */
    private String streamOnePart(
            StorageGateway source,
            StorageGateway destination,
            ObjectCopy object,
            String uploadId,
            int partNumber,
            long firstByte,
            long lastByte,
            String expectedETag) {
        StoredObjectContent content =
                source.getObjectRange(object.sourceBucket(), object.sourceKey(), firstByte, lastByte, expectedETag);
        int expected = (int) content.contentLength();
        byte[] buffer;
        try {
            buffer = content.content().readNBytes(expected);
        } catch (IOException failure) {
            // Aborted, not closed: close() reads the rest of the body first, which is pointless on
            // a dead connection.
            release(content, true, object, partNumber);
            throw StorageException.client(
                    false, "reading part " + partNumber + " of " + object.sourceKey() + " failed", failure);
        } catch (RuntimeException failure) {
            // An SDK stream also throws unchecked, on a timeout for example. Not wrapped, so
            // multipart's catch sees the real type.
            release(content, true, object, partNumber);
            throw failure;
        }
        release(content, false, object, partNumber);
        if (buffer.length != expected) {
            throw new IllegalStateException("source ended " + (expected - buffer.length) + " bytes early");
        }
        return destination.uploadPart(
                object.destinationBucket(), object.destinationKey(), uploadId, partNumber, buffer);
    }

    /** A failure to release must not hide the failure that came first. */
    private void release(StoredObjectContent content, boolean abort, ObjectCopy object, int partNumber) {
        try {
            if (abort) {
                content.abort();
            } else {
                content.close();
            }
        } catch (IOException releaseFailure) {
            log.warn(
                    "Could not release part {} stream for {}/{}",
                    partNumber,
                    object.sourceBucket(),
                    object.sourceKey(),
                    releaseFailure);
        }
    }

    /**
     * What one abort established. Only {@code CONFIRMED_GONE} proves the upload cannot reopen.
     * {@code NOT_CONFIRMED} means the call returned: go on, but keep the id for a later abort.
     * {@code FAILED} means it did not get through, and the next write would likely fail too.
     */
    private enum AbortOutcome {
        CONFIRMED_GONE,
        NOT_CONFIRMED,
        FAILED
    }

    /** Never throws, so it cannot replace the failure that led here. */
    private AbortOutcome abortAndClassify(StorageGateway destination, ObjectCopy object, String uploadId) {
        try {
            destination.abortMultipartUpload(object.destinationBucket(), object.destinationKey(), uploadId);
            return AbortOutcome.NOT_CONFIRMED;
        } catch (StorageException abortFailure) {
            if (abortFailure.isNoSuchUpload()) {
                return AbortOutcome.CONFIRMED_GONE;
            }
            log.warn(
                    "Could not abort upload {} for {}/{}",
                    uploadId,
                    object.destinationBucket(),
                    object.destinationKey(),
                    abortFailure);
            return AbortOutcome.FAILED;
        } catch (RuntimeException abortFailure) {
            log.warn(
                    "Could not abort upload {} for {}/{}",
                    uploadId,
                    object.destinationBucket(),
                    object.destinationKey(),
                    abortFailure);
            return AbortOutcome.FAILED;
        }
    }
}
