package com.streamvessel.be.service.share;

import com.streamvessel.be.repository.entity.SharePermission;
import java.util.UUID;

/**
 * Everything the notification needs, captured on the request thread while the entities are still
 * managed.
 *
 * <p>Plain values only: {@code share()} is transactional and {@code open-in-view=false}, so an
 * entity handed to the async thread would be detached. Capturing values also settles what the mail
 * says if the connection is deleted mid-flight — it describes what was granted.
 */
public record ShareNotification(
        UUID recipientRowId,
        short seenNotifyCount,
        InvitationMail invitationMail,
        String recipientEmail,
        String ownerEmail,
        String connectionName,
        String scope,
        SharePermission permission) {}
