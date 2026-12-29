package com.streamvessel.be.activity;

import com.streamvessel.be.service.account.ConnectionDeletedEvent;
import lombok.RequiredArgsConstructor;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/**
 * A connection's activity is kept until the connection is deleted, then goes with it. A plain
 * listener, so it runs inside the delete's own transaction. Matched on the owner too: the event
 * also follows a delete that found nothing of the caller's.
 */
@Component
@RequiredArgsConstructor
class ConnectionActivityConnectionListener {

    private final ConnectionActivityRepository repository;

    @EventListener
    void onConnectionDeleted(ConnectionDeletedEvent event) {
        repository.deleteByConnection(event.userId(), event.connectionId());
    }
}
