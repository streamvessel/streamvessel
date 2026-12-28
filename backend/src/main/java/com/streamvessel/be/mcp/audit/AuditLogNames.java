package com.streamvessel.be.mcp.audit;

import com.streamvessel.be.mcp.audit.dto.AuditLogEntryDto;
import com.streamvessel.be.mcp.token.McpAccessToken;
import com.streamvessel.be.mcp.token.McpAccessTokenRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.SharedConnection;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * Names a log row's token and connection, from the reader's own tokens and the connections they own
 * or have been shared. Any other id stays unnamed.
 */
@Component
@RequiredArgsConstructor
public class AuditLogNames {

    private final McpAccessTokenRepository tokens;
    private final S3ConnectionService connections;
    private final ConnectionShareService shares;

    /** The names one reader may see, read once and kept for the rows that follow. */
    public Lookup forUser(User user) {
        Map<UUID, String> connectionNames = new HashMap<>();
        for (S3ConnectionEntity connection : connections.getConnections(user.getId())) {
            connectionNames.put(connection.getId(), connection.getConnectionName());
        }
        for (SharedConnection shared : shares.findReceived(user)) {
            connectionNames.putIfAbsent(
                    shared.connection().getId(), shared.connection().getConnectionName());
        }
        return new Lookup(user.getId(), connectionNames);
    }

    /** Not thread-safe: one per request or export. */
    public final class Lookup {

        private final Long userId;
        private final Map<UUID, String> connectionNames;
        private final Map<UUID, McpAccessToken> tokensById = new HashMap<>();

        private Lookup(Long userId, Map<UUID, String> connectionNames) {
            this.userId = userId;
            this.connectionNames = connectionNames;
        }

        /** Reads the tokens these rows name that are not known yet, in one query. */
        public void load(Collection<AuditLogEntry> entries) {
            List<UUID> missing = entries.stream()
                    .map(AuditLogEntry::getTokenId)
                    .filter(Objects::nonNull)
                    .filter(id -> !tokensById.containsKey(id))
                    .distinct()
                    .toList();
            if (missing.isEmpty()) {
                return;
            }
            for (McpAccessToken token : tokens.findAllById(missing)) {
                if (userId.equals(token.getUserId())) {
                    tokensById.put(token.getId(), token);
                }
            }
        }

        /** Call {@link #load} with the row first. */
        public AuditLogEntryDto describe(AuditLogEntry entry) {
            McpAccessToken token = tokensById.get(entry.getTokenId());
            return new AuditLogEntryDto(
                    entry.getId(),
                    entry.getCreatedAt(),
                    entry.getAction(),
                    entry.getOutcome(),
                    entry.getDurationMs(),
                    entry.getTokenId(),
                    token == null ? null : token.getName(),
                    token == null ? null : token.getKind(),
                    token != null && token.getRevokedAt() != null,
                    entry.getConnectionId(),
                    connectionNames.get(entry.getConnectionId()),
                    entry.getBucket(),
                    entry.getObjectKey(),
                    entry.getTarget());
        }
    }
}
