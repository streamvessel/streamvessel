package com.streamvessel.be.transfer;

import com.streamvessel.be.service.storage.MultipartRules;
import jakarta.annotation.PostConstruct;
import java.time.Duration;
import lombok.Data;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

@Component
@ConfigurationProperties(prefix = "transfer.worker")
@Data
public class TransferProperties {

    /** Jobs this worker runs at once. Objects within a job run one after another. */
    private int maxConcurrentJobs = 2;

    /**
     * Also the cutoff between connections: an object at or below it streams in one call. A copy
     * within one connection uses {@link #serverSideCopyLimitBytes} instead.
     */
    private long partSizeBytes = 16L * 1024 * 1024;

    /**
     * The largest part {@code partSizeFor} may grow to on the streamed path, which holds a whole
     * part in memory. At 64 MiB and 10,000 parts that path stops at 625 GiB per object. The
     * server-side path holds nothing and ignores this.
     */
    private long maxPartSizeBytes = 64L * 1024 * 1024;

    /**
     * The largest object copied by one {@code copyObject} call; a larger one goes in parts. Far
     * below S3's own 5 GiB limit, because that single call writes no heartbeat while it runs and
     * must fit inside {@link #apiCallAttemptTimeout()}. A property so a test can change it.
     */
    private long serverSideCopyLimitBytes = 1L * 1024 * 1024 * 1024;

    private Duration pollInterval = Duration.ofSeconds(5);

    private Duration heartbeatTimeout = Duration.ofMinutes(5);

    /**
     * How many times a job may start before it is given up instead of queued again. A job that kills its
     * worker would otherwise do so for ever. Well above one, because a deploy or a restart uses up an
     * attempt too.
     */
    private int maxAttempts = 10;

    /**
     * The fraction of {@code heartbeatTimeout} the progress heartbeat and cancel-check cadence
     * already fires on ({@code TransferRunner}'s per-object and per-part gates), and the unit
     * {@link #apiCallAttemptTimeout()} and {@link #apiCallTimeout()} below are expressed in, so
     * the SDK bound and the job's own liveness cadence cannot drift apart.
     */
    public static final int HEARTBEAT_FRACTION = 4;

    /**
     * One HTTP attempt. At most half of {@link #apiCallTimeout()}, so a retry gets as long as the
     * first attempt had.
     */
    public Duration apiCallAttemptTimeout() {
        return heartbeatTimeout.dividedBy(HEARTBEAT_FRACTION);
    }

    /**
     * The whole call, retries included. Not enough alone to fail a stalled call before the reaper
     * acts: {@code TransferRunner} must also write a heartbeat right before each call that has no
     * checkpoint of its own.
     */
    public Duration apiCallTimeout() {
        return heartbeatTimeout.dividedBy(2);
    }

    @PostConstruct
    void validate() {
        if (partSizeBytes < MultipartRules.MINIMUM_PART_BYTES || partSizeBytes > Integer.MAX_VALUE) {
            throw new IllegalStateException("transfer.worker.part-size-bytes must be between "
                    + MultipartRules.MINIMUM_PART_BYTES + " and " + Integer.MAX_VALUE);
        }
        if (maxPartSizeBytes < partSizeBytes || maxPartSizeBytes > Integer.MAX_VALUE) {
            throw new IllegalStateException("transfer.worker.max-part-size-bytes must be between " + partSizeBytes
                    + " and " + Integer.MAX_VALUE);
        }
        // Zero or less would also zero the call timeouts, which the SDK reads as no timeout at all.
        if (heartbeatTimeout.isZero() || heartbeatTimeout.isNegative()) {
            throw new IllegalStateException("transfer.worker.heartbeat-timeout must be positive");
        }
        if (maxAttempts < 1) {
            throw new IllegalStateException("transfer.worker.max-attempts must be at least 1");
        }
    }
}
