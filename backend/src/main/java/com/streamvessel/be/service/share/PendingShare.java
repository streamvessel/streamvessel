package com.streamvessel.be.service.share;

import com.streamvessel.be.repository.PendingShareRow;
import com.streamvessel.be.repository.entity.Connector;
import java.util.List;
import java.util.UUID;

/**
 * An invitation the caller has not yet accepted or declined. {@code rows} are the raw scopes, as
 * the owner chose them; {@code grant} is what those rows amount to once narrowed to the
 * connection's own scope — the same relationship {@link SharedConnection} carries for an already
 * accepted share.
 */
public record PendingShare(
        UUID connectionId,
        Connector connector,
        String ownerEmail,
        String connectionName,
        Grant grant,
        List<PendingShareRow> rows) {}
