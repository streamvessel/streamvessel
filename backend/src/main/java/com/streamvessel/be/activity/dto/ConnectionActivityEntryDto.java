package com.streamvessel.be.activity.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.streamvessel.be.activity.ActivityChannel;
import com.streamvessel.be.activity.ActorKind;
import com.streamvessel.be.activity.ConnectionActivityAction;
import com.streamvessel.be.activity.ConnectionActivityOutcome;
import com.streamvessel.be.repository.entity.HistoryAccess;
import java.time.Instant;

/**
 * One row of a connection's activity. {@code actorName} and {@code actorEmail} are the actor's as
 * they are now, null for an account that is gone or has none; {@code tokenName} is the AI app's
 * key as it was named then.
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record ConnectionActivityEntryDto(
        Long id,
        Instant at,
        ConnectionActivityAction action,
        ConnectionActivityOutcome outcome,
        ActorKind actorKind,
        String actorName,
        String actorEmail,
        ActivityChannel channel,
        String tokenName,
        String bucket,
        String key,
        String versionId,
        Instant versionLastModified,
        String recipientEmail,
        HistoryAccess history) {}
