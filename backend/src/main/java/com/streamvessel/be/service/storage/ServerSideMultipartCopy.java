package com.streamvessel.be.service.storage;

import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import lombok.extern.slf4j.Slf4j;

/**
 * One object copied within one connection by parallel {@code UploadPartCopy}, for an object over
 * {@link #SINGLE_COPY_MAX_BYTES}, which a single {@code CopyObject} refuses. See "Copying past 5 GiB"
 * in {@code docs/design-notes/secrets-and-storage.md} for the rules this keeps.
 */
@Slf4j
public final class ServerSideMultipartCopy {

    /** S3's ceiling on one {@code CopyObject}. */
    public static final long SINGLE_COPY_MAX_BYTES = 5L * 1024 * 1024 * 1024;

    /** Smaller parts mean more of them in flight at once; S3's own minimum is 5 MiB. */
    static final long PREFERRED_PART_BYTES = 256L * 1024 * 1024;

    static final int PARTS_IN_FLIGHT = 8;

    private ServerSideMultipartCopy() {}

    /**
     * @param source the source's metadata, as read by the caller: its length ranges the parts, its
     *     ETag pins them, and its headers and storage class are what the new object carries
     */
    public static void copy(
            StorageGateway gw,
            String sourceBucket,
            String sourceKey,
            String destinationBucket,
            String destinationKey,
            ObjectMeta source) {
        // In place, the parts' pin ends where the completion starts: a revision written in
        // between would be replaced by the old bytes unless the completion is pinned too.
        boolean inPlace = sourceBucket.equals(destinationBucket) && sourceKey.equals(destinationKey);
        copy(
                gw,
                sourceBucket,
                sourceKey,
                null,
                destinationBucket,
                destinationKey,
                source,
                inPlace ? source.eTag() : null);
    }

    /**
     * One version of the source, or its current object when {@code sourceVersionId} is null.
     *
     * @param completionIfMatch the revision the completion may replace at the destination, or null
     *     to complete unconditionally
     * @return what the completion made, or null when the decorator found the copy already done
     */
    public static CopiedObject copy(
            StorageGateway gw,
            String sourceBucket,
            String sourceKey,
            String sourceVersionId,
            String destinationBucket,
            String destinationKey,
            ObjectMeta source,
            String completionIfMatch) {
        long size = source.contentLength();
        long partSize = partSizeFor(size);
        int partCount = Math.toIntExact(Math.ceilDiv(size, partSize));
        String uploadId =
                gw.createMultipartUpload(destinationBucket, destinationKey, ObjectAttributes.of(source, true));

        // One writer per slot, and closing the executor publishes every write: no lock, no sort.
        MultipartPart[] parts = new MultipartPart[partCount];
        AtomicInteger next = new AtomicInteger(1);
        AtomicReference<RuntimeException> failure = new AtomicReference<>();
        // Each worker draws the next part number until none are left or one part has failed; a part
        // already running finishes rather than being interrupted, so the abort below never races it.
        try (ExecutorService workers = Executors.newVirtualThreadPerTaskExecutor()) {
            for (int i = 0; i < Math.min(PARTS_IN_FLIGHT, partCount); i++) {
                workers.submit(() -> {
                    int partNumber;
                    while (failure.get() == null && (partNumber = next.getAndIncrement()) <= partCount) {
                        long first = (partNumber - 1L) * partSize;
                        long last = Math.min(first + partSize, size) - 1;
                        try {
                            String eTag = sourceVersionId == null
                                    ? gw.uploadPartCopy(
                                            destinationBucket,
                                            destinationKey,
                                            uploadId,
                                            partNumber,
                                            sourceBucket,
                                            sourceKey,
                                            first,
                                            last,
                                            source.eTag())
                                    : gw.uploadPartCopy(
                                            destinationBucket,
                                            destinationKey,
                                            uploadId,
                                            partNumber,
                                            sourceBucket,
                                            sourceKey,
                                            sourceVersionId,
                                            first,
                                            last,
                                            source.eTag());
                            parts[partNumber - 1] = new MultipartPart(partNumber, eTag);
                        } catch (RuntimeException e) {
                            failure.compareAndSet(null, e);
                        }
                    }
                });
            }
        }

        try {
            if (failure.get() != null) {
                throw failure.get();
            }
            return completionIfMatch == null
                    ? gw.completeMultipartUpload(destinationBucket, destinationKey, uploadId, List.of(parts))
                    : gw.completeMultipartUpload(
                            destinationBucket, destinationKey, uploadId, List.of(parts), completionIfMatch);
        } catch (RuntimeException e) {
            abortQuietly(gw, destinationBucket, destinationKey, uploadId, e);
            throw e;
        }
    }

    static long partSizeFor(long size) {
        long partSize = MultipartRules.partSizeFor(size, PREFERRED_PART_BYTES);
        if (partSize > MultipartRules.MAXIMUM_PART_BYTES) {
            throw new IllegalArgumentException("object is " + size + " bytes, over S3's limit of "
                    + MultipartRules.MAXIMUM_PART_BYTES * MultipartRules.MAX_PART_NUMBER + " bytes for one object");
        }
        return partSize;
    }

    private static void abortQuietly(
            StorageGateway gw, String bucket, String key, String uploadId, RuntimeException cause) {
        try {
            gw.abortMultipartUpload(bucket, key, uploadId);
        } catch (RuntimeException abortFailure) {
            log.warn("Could not abort multipart copy {} to {}/{}", uploadId, bucket, key, abortFailure);
            cause.addSuppressed(abortFailure);
        }
    }
}
