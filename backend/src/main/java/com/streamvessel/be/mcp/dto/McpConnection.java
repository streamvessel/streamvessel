package com.streamvessel.be.mcp.dto;

import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.ConnectorGuard;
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
 * {@code storageType} is {@code s3} or {@code azure}, and {@code limits} what is different on that
 * storage, null for S3. It names no tool, because a deployment can switch some off.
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
        String storageType,
        String endpoint,
        String bucketPath,
        boolean owned,
        String ownerEmail,
        List<String> allowed,
        String limits) {

    public static final String AZURE_LIMITS = "A bucket here is an Azure container and an object is a blob. "
            + "Not available on it: the public-access check, listing or discarding unfinished uploads in bulk, "
            + "changing an access tier (the storage class; reading it works), and automations. Old versions and "
            + "deleted files are kept only if versioning is on for the whole storage account, which Azure does not "
            + "tell, so treat an overwrite or a delete as final. A deletion has no date. Metadata names are stored in "
            + "lowercase, with any character but letters, digits and _ turned into _. A name with a '.' or "
            + "'..' path segment cannot be reached.";

    public static McpConnection owned(S3ConnectionEntity connection, String bucketPath, List<String> allowed) {
        return new McpConnection(
                connection.getId(),
                connection.getConnectionName(),
                storageTypeOf(connection),
                connection.getServiceEndpoint(),
                bucketPath,
                true,
                null,
                allowed,
                limitsOf(connection));
    }

    public static McpConnection shared(SharedConnection shared, String bucketPath, List<String> allowed) {
        S3ConnectionEntity connection = shared.connection();
        return new McpConnection(
                connection.getId(),
                connection.getConnectionName(),
                storageTypeOf(connection),
                // Azure's endpoint names the owner's account.
                ConnectorGuard.isAzure(connection) ? null : connection.getServiceEndpoint(),
                bucketPath,
                false,
                shared.ownerEmail(),
                allowed,
                limitsOf(connection));
    }

    private static String storageTypeOf(S3ConnectionEntity connection) {
        return Connector.orDefault(connection.getConnector()).wireName();
    }

    private static String limitsOf(S3ConnectionEntity connection) {
        return ConnectorGuard.isAzure(connection) ? AZURE_LIMITS : null;
    }
}
