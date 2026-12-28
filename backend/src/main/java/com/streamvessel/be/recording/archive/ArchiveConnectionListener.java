package com.streamvessel.be.recording.archive;

import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.service.account.ConnectionDeletedEvent;
import java.time.Clock;
import java.time.Instant;
import lombok.RequiredArgsConstructor;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/**
 * Deleting a recordings connection (Zoom, Webex) deletes its tokens, its rule and the rule's items; deleting a
 * destination disables the rules that wrote to it, saying why. A plain listener, so it runs inside
 * the delete's own transaction. The event carries no connector, so both are tried for every id;
 * each is a no-op for a connection it does not concern.
 */
@Component
@RequiredArgsConstructor
class ArchiveConnectionListener {

    static final String DESTINATION_DELETED = "The destination connection was deleted; choose another one.";

    private final S3ConnectionRepository connections;
    private final OAuthConnectionTokenRepository tokens;
    private final ArchiveRuleRepository rules;
    private final ArchiveItemRepository items;
    private final Clock clock;
    private final ArchiveUploads uploads;

    @EventListener
    void onConnectionDeleted(ConnectionDeletedEvent event) {
        // The event fires for any id the caller named, including one that is another user's and so
        // was not deleted: only a row that is really gone takes its tokens and rules with it.
        if (connections.existsById(event.connectionId())) {
            return;
        }
        tokens.deleteByConnectionId(event.connectionId());
        rules.findBySourceConnectionId(event.connectionId())
                .filter(rule -> rule.getUserId().equals(event.userId()))
                .ifPresent(rule -> {
                    uploads.abandon(rule);
                    items.deleteByRuleId(rule.getId());
                    rules.delete(rule);
                });
        Instant now = clock.instant();
        for (ArchiveRule rule : rules.findAllByDestinationConnectionId(event.connectionId())) {
            if (!rule.getUserId().equals(event.userId())) {
                continue;
            }
            rule.setEnabled(false);
            rule.setLastError(DESTINATION_DELETED);
            rule.setUpdatedAt(now);
            rules.save(rule);
        }
    }
}
