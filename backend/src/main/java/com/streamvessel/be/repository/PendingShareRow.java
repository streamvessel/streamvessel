package com.streamvessel.be.repository;

import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import java.util.UUID;

/**
 * One scope of a still-pending invitation, projected to strings and primitives — never
 * {@code ConnectionShareEntity} — so this recipient-keyed read of {@code connection_shares},
 * filtered to PENDING rather than to acceptance, can never be handed to {@code toGrant} or
 * {@code ConnectionAccess} the way an accepted share's rows are.
 */
public record PendingShareRow(
        UUID connectionId,
        UUID shareId,
        String bucket,
        String keyPrefix,
        SharePermission permission,
        HistoryAccess historyAccess) {}
