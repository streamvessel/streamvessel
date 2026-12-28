package com.streamvessel.be.transfer.dto;

import com.streamvessel.be.transfer.TransferJobSummary;
import com.streamvessel.be.transfer.TransferMode;
import com.streamvessel.be.transfer.TransferStatus;
import java.time.Instant;
import java.util.UUID;

/**
 * @param percentComplete derived from bytesDone/bytesTotal; not meaningful until the worker has
 *                         enumerated the objects, so it reads 0 on the 202 response from create.
 *                         An empty prefix, or one holding only zero-byte objects, leaves nothing to
 *                         weigh by bytes: it reads 100 once the job is finished, or tracks completed
 *                         object counts instead while still running.
 */
public record TransferDto(
        UUID id,
        TransferStatus status,
        TransferMode mode,
        String sourceBucket,
        String sourcePrefix,
        String destinationBucket,
        String destinationPrefix,
        long objectsTotal,
        long objectsDone,
        long objectsFailed,
        long bytesTotal,
        long bytesDone,
        long serverSideBytes,
        int percentComplete,
        String errorText,
        Instant createdAt,
        Instant startedAt,
        Instant finishedAt) {

    public static TransferDto from(TransferJobSummary job) {
        return new TransferDto(
                job.getId(),
                job.getStatus(),
                job.getMode(),
                job.getSourceBucket(),
                job.getSourcePrefix(),
                job.getDestinationBucket(),
                job.getDestinationPrefix(),
                job.getObjectsTotal(),
                job.getObjectsDone(),
                job.getObjectsFailed(),
                job.getBytesTotal(),
                job.getBytesDone(),
                job.getServerSideBytes(),
                percentComplete(job),
                job.getErrorText(),
                job.getCreatedAt(),
                job.getStartedAt(),
                job.getFinishedAt());
    }

    /**
     * {@code done * 100 / total} the naive way overflows a {@code long} once {@code done} passes
     * roughly 92 PB (bytes) — reachable within the 100,000-object enumeration ceiling on the
     * server-side path — and yields a negative percentage. Dividing first keeps both ratios inside
     * {@code double}'s range regardless of magnitude, at the cost of exactness no caller needs from
     * a rounded 0-100 progress figure.
     */
    private static int percentComplete(TransferJobSummary job) {
        long bytesTotal = job.getBytesTotal();
        if (bytesTotal > 0) {
            return ratioPercent(job.getBytesDone(), bytesTotal);
        }
        if (job.getStatus().isTerminal()) {
            return 100;
        }
        long objectsTotal = job.getObjectsTotal();
        return objectsTotal == 0 ? 0 : ratioPercent(job.getObjectsDone(), objectsTotal);
    }

    private static int ratioPercent(long done, long total) {
        return (int) Math.min(100, (double) done / total * 100);
    }
}
