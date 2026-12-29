package com.streamvessel.be.mcp.dto;

import java.time.Instant;

/**
 * One row of a connection's activity.
 *
 * @param who the actor's name, or their email when they have none; null for an account that is gone
 * @param actorKind {@code OWNER} or {@code RECIPIENT}
 * @param throughAiApp whether the change came through an AI app's key rather than the web app
 * @param aiAppName that key's name as it was then
 * @param action what happened, e.g. {@code RESTORE}, {@code UNDELETE}, {@code PURGE}
 * @param outcome {@code COMPLETED}, {@code FAILED}, or {@code ATTEMPTED} for a purge whose answer never came
 * @param versionLastModified when the version the row names was written
 * @param recipientEmail for a share's History change, whose share it was
 * @param history for a share's History change, the setting it was given
 */
public record McpConnectionActivityEntry(
        Instant at,
        String who,
        String actorKind,
        boolean throughAiApp,
        String aiAppName,
        String action,
        String outcome,
        String bucket,
        String key,
        String versionId,
        Instant versionLastModified,
        String recipientEmail,
        String history) {}
