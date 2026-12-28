package com.streamvessel.be.recording.archive;

import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.account.S3ConnectionService;
import java.time.Duration;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * Opens a rule's destination. Credentials come from the rule's own user id through
 * {@link S3ConnectionService}, never a security context: the worker has none.
 */
@Component
@RequiredArgsConstructor
public class ArchiveDestinations {

    /**
     * The worker moves recordings of gigabytes in one {@code putObject} (multipart past a part's
     * size), so it gets the long-running bound, not the API's.
     */
    static final S3ClientProvider.ClientTimeouts TIMEOUTS =
            new S3ClientProvider.ClientTimeouts(Duration.ofHours(6), Duration.ofMinutes(10));

    private final S3ConnectionService connections;
    private final S3ClientProvider clients;

    /** 404 (ResponseStatusException) when the connection is gone or not the user's; 400 when not S3. */
    public ArchiveDestination open(Long userId, UUID connectionId, String bucket) {
        S3ConnectionEntity connection = connections.getConnection(userId, connectionId);
        ConnectorGuard.requireS3(connection);
        return new S3ArchiveDestination(clients.getStorageGateway(connection, bucket, TIMEOUTS), bucket);
    }
}
