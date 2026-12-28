package com.streamvessel.be.recording.archive;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;
import java.util.UUID;

/**
 * A recordings connection's archive rule, as {@code PUT} takes it and {@code GET} answers it. The nine
 * fields from {@code nextRunAt} to {@code recentFailures}, and {@code users}, are read-only: a body may
 * carry them and they are ignored.
 *
 * @param destinationPrefix normalized to {@code ''} or {@code a/b/}
 * @param userIds company connections only; null means everyone, and personal is always null. A
 *     {@code PUT} may name a Zoom user by id or email; the answer holds Zoom ids (Webex: emails)
 * @param zoomUserIds {@code userIds} under its first name, for clients written for Zoom alone: read
 *     when {@code userIds} is absent, and always answered equal to it
 * @param afterCopy {@code KEEP}, {@code TRASH}, or {@code DELETE}: permanently, as soon as the copy is verified
 * @param trashAfterDays 0 to 30, used when {@code afterCopy} is {@code TRASH}
 * @param intervalHours one of 1, 6, 12, 24, 168
 * @param archiveFrom ISO date; recordings that started before it are ignored
 * @param users read-only: {@code userIds} with each user's email, in the same order
 */
public record ArchiveRuleDto(
        UUID destinationConnectionId,
        String destinationBucket,
        String destinationPrefix,
        List<String> kinds,
        List<String> userIds,
        String afterCopy,
        Integer trashAfterDays,
        Integer intervalHours,
        String archiveFrom,
        Boolean enabled,
        @JsonInclude(JsonInclude.Include.NON_NULL) String nextRunAt,
        @JsonInclude(JsonInclude.Include.NON_NULL) String lastRunAt,
        @JsonInclude(JsonInclude.Include.NON_NULL) String lastRunStatus,
        @JsonInclude(JsonInclude.Include.NON_NULL) String lastError,
        Long copied,
        Long trashed,
        Long deleted,
        Long failed,
        List<Failure> recentFailures,
        List<String> zoomUserIds,
        @JsonInclude(JsonInclude.Include.NON_NULL) List<User> users) {

    public ArchiveRuleDto {
        if (userIds == null) {
            userIds = zoomUserIds;
        }
        zoomUserIds = userIds;
    }

    public record Failure(String name, String error, String at) {}

    public record User(String id, String email) {}
}
