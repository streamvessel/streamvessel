package com.streamvessel.be.controller.dto.settings;

import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.repository.entity.ShareRecipientEntity;
import com.streamvessel.be.service.share.GrantedShare;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.Optional;
import java.util.UUID;

/**
 * A grant as the owner sees it: who holds it, over what, at which level, whether we have told
 * them, and whether they have accepted.
 *
 * <p>{@code notifiedAt} and {@code notifyStatus} are per-{@code (connection, recipient)}, so a
 * second scope granted to an already-notified person reports the first send. That is the question
 * the fields answer: has this person been told about this connection.
 *
 * <p>There is deliberately no {@code recipientRegistered}. Reporting whether an address has an
 * account made this endpoint an unthrottled account-existence oracle; the notification
 * state answers the owner's real question without disclosing anything about the recipient.
 *
 * <p>{@code acceptedAt} is the deliberate exception to that rule: it is a fact about the
 * recipient, but a safe one. Accepting is an affirmative act, so it cannot be used to enumerate
 * anyone the way {@code recipientRegistered} could, and it is stamped once and never cleared —
 * declining is never reported to the owner, including a withdrawal after acceptance, so this field
 * cannot be watched to learn about one.
 *
 * <p>{@code invitationResendAvailableAt} is set while the pair's resends for today are used up
 * (Resend is refused, and a grant sends nothing): it is when they come back. Null once accepted.
 * {@code invitationEmailWithheld} is set only on the grant's own answer: this grant was due the
 * invitation email and that limit held it back.
 *
 * <p>{@code publicLinkId} is set on a share the recipient made by adding one of the owner's public
 * links: the owner sees who added it and can remove them like any other share.
 *
 * <p>{@code history} is what the recipient may do with a file's history in this scope, clamped to
 * the level; a client that reads it knows the backend can store it.
 *
 * <p>{@code lastUploadAt} is set on an Upload only share once the person has sent a file: when the
 * newest one arrived. What they sent is the owner's own storage, so it says nothing the owner could
 * not see by opening the folder.
 */
public record ConnectionShareDto(
        UUID shareId,
        UUID connectionId,
        String recipientEmail,
        String bucket,
        String keyPrefix,
        SharePermission permission,
        HistoryAccess history,
        LocalDateTime createdAt,
        Instant notifiedAt,
        ShareNotifyStatus notifyStatus,
        Instant acceptedAt,
        UUID publicLinkId,
        Instant invitationResendAvailableAt,
        boolean invitationEmailWithheld,
        Instant lastUploadAt) {

    public static ConnectionShareDto fromGranted(
            GrantedShare granted, Optional<Instant> invitationResendAvailableAt, boolean invitationEmailWithheld) {
        return fromGranted(granted, invitationResendAvailableAt, invitationEmailWithheld, null);
    }

    public static ConnectionShareDto fromGranted(
            GrantedShare granted,
            Optional<Instant> invitationResendAvailableAt,
            boolean invitationEmailWithheld,
            Instant lastUploadAt) {
        ConnectionShareEntity share = granted.share();
        ShareRecipientEntity recipient = granted.recipient();
        return new ConnectionShareDto(
                share.getId(),
                share.getConnectionId(),
                share.getRecipientEmail(),
                share.getBucket(),
                share.getKeyPrefix(),
                share.getPermission(),
                share.heldHistory(),
                share.getCreatedAt(),
                recipient == null ? null : recipient.getNotifiedAt(),
                notifyStatusOf(recipient),
                granted.acceptedAt(),
                share.getPublicLinkId(),
                invitationResendAvailableAt.orElse(null),
                invitationEmailWithheld,
                lastUploadAt);
    }

    /** SENDING is a transient the owner must never observe: it reads as PENDING before the first
     *  send and SENT once one has gone out, the same rule releaseClaim applies to the stored value. */
    private static ShareNotifyStatus notifyStatusOf(ShareRecipientEntity recipient) {
        if (recipient == null) {
            return ShareNotifyStatus.PENDING;
        }
        return switch (recipient.getNotifyStatus()) {
            case PENDING -> ShareNotifyStatus.PENDING;
            case SENT -> ShareNotifyStatus.SENT;
            case FAILED -> ShareNotifyStatus.FAILED;
            case SKIPPED -> ShareNotifyStatus.SKIPPED;
            case SENDING -> recipient.getNotifiedAt() == null ? ShareNotifyStatus.PENDING : ShareNotifyStatus.SENT;
        };
    }
}
