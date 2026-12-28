package com.streamvessel.be.webhook.dto;

import java.time.Instant;
import java.util.UUID;

/**
 * An automation as its owner sees it, listed or alone. Never carries the secret or the header
 * value; only the reveal endpoints return those.
 *
 * @param targetHost     the host approval is about, lowercased, port included when not 443
 * @param linkMinutes    0 when the download link is off
 * @param headerName     null when no header is set
 * @param managedRef     the n8n workflow; null on a custom automation
 * @param lastCheckedAt  null before the first check
 * @param nextCheckAt    null unless the automation is checked ({@code active} or {@code failing})
 * @param lastSentAt     the last delivery the target accepted; null if none
 * @param failingSince   the first failed delivery of the current run of failures; null otherwise
 * @param lastStatusCode the target's answer to the latest attempt; null if none answered
 * @param missedEvents   files found but not queued because the backlog was full
 * @param previousSecretValidUntil when the old secret stops signing; set only while a rotation overlaps
 */
public record AutomationResponse(
        UUID id,
        String name,
        UUID connectionId,
        String connectionName,
        String bucket,
        String prefix,
        boolean recursive,
        String glob,
        CheckInterval interval,
        String targetUrl,
        String targetHost,
        int linkMinutes,
        boolean signatureEnabled,
        String headerName,
        AutomationKind kind,
        ManagedRefDto managedRef,
        AutomationStatus status,
        Instant lastCheckedAt,
        Instant nextCheckAt,
        Instant lastSentAt,
        Instant failingSince,
        Integer lastStatusCode,
        long missedEvents,
        Instant previousSecretValidUntil,
        Instant createdAt,
        ActorDto createdBy) {}
