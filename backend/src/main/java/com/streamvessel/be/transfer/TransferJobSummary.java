package com.streamvessel.be.transfer;

import java.time.Instant;
import java.util.UUID;

/**
 * What a transfer's owner sees of it. Everything but {@code sourceKeys}, which can hold a megabyte
 * and must not be loaded for every row of a list.
 */
public interface TransferJobSummary {

    UUID getId();

    TransferStatus getStatus();

    TransferMode getMode();

    String getSourceBucket();

    String getSourcePrefix();

    String getDestinationBucket();

    String getDestinationPrefix();

    long getObjectsTotal();

    long getObjectsDone();

    long getObjectsFailed();

    long getBytesTotal();

    long getBytesDone();

    long getServerSideBytes();

    String getErrorText();

    Instant getCreatedAt();

    Instant getStartedAt();

    Instant getFinishedAt();
}
