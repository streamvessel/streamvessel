package com.streamvessel.be.transfer.dto;

import com.streamvessel.be.transfer.TransferJobObject;
import com.streamvessel.be.transfer.TransferObjectOutcome;
import java.time.Instant;
import java.util.UUID;

public record TransferJobObjectDto(
        UUID id,
        String sourceKey,
        String destinationKey,
        TransferObjectOutcome outcome,
        long bytes,
        Boolean serverSide,
        String errorText,
        Instant finishedAt) {

    public static TransferJobObjectDto from(TransferJobObject object) {
        return new TransferJobObjectDto(
                object.getId(),
                object.getSourceKey(),
                object.getDestinationKey(),
                object.getOutcome(),
                object.getBytes(),
                object.getServerSide(),
                object.getErrorText(),
                object.getFinishedAt());
    }
}
