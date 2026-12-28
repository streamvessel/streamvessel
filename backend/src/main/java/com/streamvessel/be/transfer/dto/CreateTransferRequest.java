package com.streamvessel.be.transfer.dto;

import com.streamvessel.be.transfer.TransferMode;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.UUID;

/**
 * @param sourceKeys specific objects to move, all of which must sit under {@code sourcePrefix};
 *                   null moves everything under the prefix. An empty list is refused rather than
 *                   silently moving nothing. Each entry is capped at 1024, S3's own key length
 *                   limit — a requested key the listing never returns is recorded as a failed
 *                   {@code transfer_job_objects} row, and without this cap an arbitrarily long
 *                   caller-supplied "key" could overflow that row's own column.
 */
public record CreateTransferRequest(
        @NotNull UUID sourceConnectionId,
        @NotBlank @Size(max = 255) String sourceBucket,
        @NotNull @Size(max = 1023) String sourcePrefix,
        @Size(max = 1000) List<@Size(max = 1024) String> sourceKeys,
        @NotNull UUID destinationConnectionId,
        @NotBlank @Size(max = 255) String destinationBucket,
        @NotNull @Size(max = 1023) String destinationPrefix,
        @NotNull TransferMode mode) {}
