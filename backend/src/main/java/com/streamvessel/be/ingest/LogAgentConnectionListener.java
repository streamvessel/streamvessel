package com.streamvessel.be.ingest;

import com.streamvessel.be.service.account.ConnectionDeletedEvent;
import java.time.Clock;
import lombok.RequiredArgsConstructor;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/**
 * Deleting a connection revokes its log agents, which would otherwise hold credentials for a folder
 * with no connection behind it. A plain listener, so it runs inside the delete's own transaction.
 */
@Component
@RequiredArgsConstructor
class LogAgentConnectionListener {

    private final LogAgentRepository agents;
    private final Clock clock;

    @EventListener
    void onConnectionDeleted(ConnectionDeletedEvent event) {
        agents.revokeByConnection(event.userId(), event.connectionId(), clock.instant());
    }
}
