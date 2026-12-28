package com.streamvessel.be.mcp.dto;

import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.share.SharedConnection;
import java.util.List;
import java.util.UUID;

/**
 * A storage connection as an agent sees it — no accessKey, secretKey or salt, unlike the entity.
 *
 * {@code bucketPath} is the boundary the model needs before it starts guessing bucket names: a
 * refusal outside it is not something more arguments can fix. It reports what this token reaches
 * on the connection, which may be narrower than the connection itself, and is absent when the
 * token reaches several buckets — {@code list_buckets} names them.
 *
 * {@code allowed} is what the caller may do somewhere on the connection: operation names, LIST,
 * OPEN, WRITE (create new files), REPLACE (overwrite, edit metadata) and DELETE — what both the
 * token's file permissions and the connection's or share's level allow. Strings, so the
 * return-type graph stays inside the DTO package. Both it and {@code bucketPath} are computed by the
 * caller, which is the only place that holds the token's permissions as well as the grant.
 */
public record McpConnection(
        UUID id,
        String name,
        String endpoint,
        String bucketPath,
        boolean owned,
        String ownerEmail,
        List<String> allowed) {

    public static McpConnection owned(S3ConnectionEntity connection, String bucketPath, List<String> allowed) {
        return new McpConnection(
                connection.getId(),
                connection.getConnectionName(),
                connection.getServiceEndpoint(),
                bucketPath,
                true,
                null,
                allowed);
    }

    public static McpConnection shared(SharedConnection shared, String bucketPath, List<String> allowed) {
        return new McpConnection(
                shared.connection().getId(),
                shared.connection().getConnectionName(),
                shared.connection().getServiceEndpoint(),
                bucketPath,
                false,
                shared.ownerEmail(),
                allowed);
    }
}
