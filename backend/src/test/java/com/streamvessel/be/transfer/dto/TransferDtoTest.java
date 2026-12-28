package com.streamvessel.be.transfer.dto;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.transfer.TransferJob;
import com.streamvessel.be.transfer.TransferMode;
import com.streamvessel.be.transfer.TransferStatus;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class TransferDtoTest {

    private static TransferJob job(TransferStatus status) {
        TransferJob job = new TransferJob();
        job.setId(UUID.randomUUID());
        job.setUserId(7L);
        job.setSourceConnectionId(UUID.randomUUID());
        job.setSourceBucket("src");
        job.setSourcePrefix("a/");
        job.setDestinationConnectionId(UUID.randomUUID());
        job.setDestinationBucket("dst");
        job.setDestinationPrefix("b/");
        job.setMode(TransferMode.COPY);
        job.setStatus(status);
        return job;
    }

    @Test
    void bytesWeighDoneAgainstTotalWhenThereAreBytesToWeigh() {
        TransferJob job = job(TransferStatus.RUNNING);
        job.setBytesTotal(200);
        job.setBytesDone(50);

        assertThat(TransferDto.from(job).percentComplete()).isEqualTo(25);
    }

    @Test
    void aQueuedJobWithNothingEnumeratedYetReadsZero() {
        TransferJob job = job(TransferStatus.QUEUED);

        assertThat(TransferDto.from(job).percentComplete()).isEqualTo(0);
    }

    @Test
    void aFinishedJobWithNoBytesToWeighReadsFullyComplete() {
        // An empty prefix, or one holding only zero-byte objects: bytesTotal stays 0 for the whole
        // job, and the job is genuinely done - it must not read as 0% forever.
        for (TransferStatus terminal : new TransferStatus[] {
            TransferStatus.SUCCEEDED, TransferStatus.PARTIAL, TransferStatus.FAILED, TransferStatus.CANCELLED
        }) {
            TransferJob job = job(terminal);

            assertThat(TransferDto.from(job).percentComplete())
                    .as("status %s", terminal)
                    .isEqualTo(100);
        }
    }

    @Test
    void aRunningJobWithNoBytesToWeighTracksCompletedObjectCountsInstead() {
        TransferJob job = job(TransferStatus.RUNNING);
        job.setObjectsTotal(5);
        job.setObjectsDone(2);

        assertThat(TransferDto.from(job).percentComplete()).isEqualTo(40);
    }

    @Test
    void aTransferPastNinetyTwoPetabytesDoesNotReadAsANegativePercentage() {
        // bytesDone * 100 overflows a long above roughly 92 PB - reachable within the 100,000-object
        // enumeration ceiling on the server-side path, which buffers nothing per object.
        TransferJob job = job(TransferStatus.RUNNING);
        job.setBytesTotal(100_000_000_000_000_000L);
        job.setBytesDone(100_000_000_000_000_000L);

        assertThat(TransferDto.from(job).percentComplete()).isEqualTo(100);
    }

    @Test
    void aTransferPastNinetyTwoPetabytesStillReportsAProportionalPercentage() {
        TransferJob job = job(TransferStatus.RUNNING);
        job.setBytesTotal(200_000_000_000_000_000L);
        job.setBytesDone(100_000_000_000_000_000L);

        assertThat(TransferDto.from(job).percentComplete()).isEqualTo(50);
    }
}
