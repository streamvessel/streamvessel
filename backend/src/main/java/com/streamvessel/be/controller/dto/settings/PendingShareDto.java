package com.streamvessel.be.controller.dto.settings;

import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.service.share.PendingShare;
import java.util.List;
import java.util.UUID;

/**
 * A grant the caller has not yet accepted or declined.
 *
 * <p>Unlike the removed {@code DeclinedShareDto}, this deliberately carries the sharer-chosen
 * connection name and every scope's bucket and key prefix — an exception to the rule against it, on narrower ground:
 * a pending row is cleared by one decline, and the list is bounded by
 * {@code maxConnectionsPerOwnerPerRecipient}, so it can never become an uncleanable list, which is
 * why the declined list is not rendered. A recipient also cannot answer an invitation they cannot identify.
 */
public record PendingShareDto(
        UUID connectionId, Connector connector, String ownerEmail, String connectionName, List<SharedScopeDto> scopes) {

    public static PendingShareDto fromPendingShare(PendingShare pending) {
        return new PendingShareDto(
                pending.connectionId(),
                pending.connector(),
                pending.ownerEmail(),
                pending.connectionName(),
                pending.rows().stream()
                        .map(row -> new SharedScopeDto(
                                row.shareId(),
                                row.bucket(),
                                row.keyPrefix(),
                                row.permission(),
                                false,
                                row.historyAccess().within(row.permission())))
                        .toList());
    }
}
