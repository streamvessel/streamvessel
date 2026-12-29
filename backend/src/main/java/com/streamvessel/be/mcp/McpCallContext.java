package com.streamvessel.be.mcp;

import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.TokenScopes;
import com.streamvessel.be.mcp.transport.McpTokenAuthentication;
import com.streamvessel.be.mcp.transport.McpTokenCaller;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.ProviderCapabilities;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.EnumSet;
import java.util.Set;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;

/**
 * What a tool's caller may touch: its file operations and the connection a call names, resolved
 * through {@code ConnectionShareService} like the REST API, so a shared connection arrives inside
 * its grant. Each question takes the {@link ToolCaller}; the overloads without one use the MCP
 * token of the current request. {@link #requireOperations} runs before a tool checks its arguments,
 * so a missing permission is reported first; the gateway checks operations again per key.
 */
@Component
@RequiredArgsConstructor
public class McpCallContext {

    /** Worded so an agent can relay it; the user fixes it on the MCP access page. */
    public static final String AUTOMATIONS_REFUSAL =
            "This token isn't allowed to manage automations. The user can allow it on the MCP access page.";

    private final UserService userService;
    private final ConnectionShareService connectionShareService;
    private final S3ClientProvider s3ClientProvider;

    /** The MCP token calling in this request, or null. */
    public ToolCaller caller() {
        return SecurityContextHolder.getContext().getAuthentication() instanceof McpTokenAuthentication auth
                ? McpTokenCaller.of(auth)
                : null;
    }

    /** The caller's user id, once its file permissions allow all of {@code required}. */
    public Long requireOperations(ToolCaller caller, Set<FileOperation> required) {
        if (caller == null) {
            throw new McpToolException("Not authenticated.");
        }
        // In declaration order, so a refusal names the permissions the same way every time.
        Set<FilePermission> missing = EnumSet.noneOf(FilePermission.class);
        required.stream()
                .flatMap(operation -> FilePermissions.neededFor(operation).stream())
                .filter(permission -> !caller.filePermissions().holds(permission))
                .forEach(missing::add);
        if (!missing.isEmpty()) {
            throw new McpToolException(caller.missingPermissionsRefusal(missing));
        }
        return caller.userId();
    }

    public Long requireOperations(Set<FileOperation> required) {
        return requireOperations(caller(), required);
    }

    /** True when the caller's file permissions allow {@code operation}; false with no caller. */
    public boolean allows(ToolCaller caller, FileOperation operation) {
        return caller != null && caller.filePermissions().allows(operation);
    }

    public boolean allows(FileOperation operation) {
        return allows(caller(), operation);
    }

    /** Whether the caller's automations permission covers {@code required}; independent of file permissions. */
    public boolean allowsAutomations(ToolCaller caller, McpAutomationPermission required) {
        return caller != null && caller.automations().allows(required);
    }

    public boolean allowsAutomations(McpAutomationPermission required) {
        return allowsAutomations(caller(), required);
    }

    /** The automation tools' gate; also refuses no caller, which would otherwise read as the web session. */
    public void requireAutomations(ToolCaller caller, McpAutomationPermission required) {
        if (!allowsAutomations(caller, required)) {
            throw new McpToolException(AUTOMATIONS_REFUSAL);
        }
    }

    public void requireAutomations(McpAutomationPermission required) {
        requireAutomations(caller(), required);
    }

    /** The caller's account, once its file permissions allow {@code required}. */
    public User requireUser(ToolCaller caller, Set<FileOperation> required) {
        return userService.getUserById(requireOperations(caller, required));
    }

    public User requireUser(Set<FileOperation> required) {
        return requireUser(caller(), required);
    }

    /** Which token is calling in this request, or null. Never the credential itself. */
    public UUID tokenId() {
        ToolCaller caller = caller();
        return caller == null ? null : caller.tokenId();
    }

    /** What the caller's file permissions allow, everywhere it may go; nothing with no caller. */
    public Set<FileOperation> operationsOf(ToolCaller caller) {
        return caller == null
                ? EnumSet.noneOf(FileOperation.class)
                : caller.filePermissions().operations();
    }

    public Set<FileOperation> tokenOperations() {
        return operationsOf(caller());
    }

    /** Where the caller may operate. */
    public TokenScopes scopesOf(ToolCaller caller) {
        return caller == null ? TokenScopes.UNRESTRICTED : caller.scopes();
    }

    public TokenScopes tokenScopes() {
        return scopesOf(caller());
    }

    /**
     * How this call may reach {@code connectionId}, as owner or through a share. Anything else,
     * including a connection outside the caller's scopes, is the same 404 as a missing one.
     */
    public ConnectionAccess authorizeConnection(ToolCaller caller, Set<FileOperation> required, UUID connectionId) {
        User user = requireUser(caller, required);
        // Before resolveAccess, so a connection the caller was never given costs no lookup.
        if (!scopesOf(caller).covers(connectionId)) {
            throw ConnectionShareService.connectionNotFound();
        }
        ConnectionAccess access = connectionShareService.resolveAccess(user, connectionId);
        if (!reaches(caller, access)) {
            throw refusalOf(access);
        }
        return access;
    }

    public ConnectionAccess authorize(Set<FileOperation> required, UUID connectionId) {
        return authorizeConnection(caller(), required, connectionId);
    }

    /**
     * Why this call cannot go on. A connector with no object storage is said out loud, because the
     * caller holds the connection and a model told only "not found" would keep looking for it;
     * anything else stays the 404.
     */
    private static RuntimeException refusalOf(ConnectionAccess access) {
        if (!ConnectorGuard.isObjectStorage(access.connection().getConnector())) {
            return new McpToolException(
                    ConnectorGuard.toolRefusal(access.connection().getConnector()));
        }
        return ConnectionShareService.connectionNotFound();
    }

    /**
     * Whether the caller reaches the connection at all: it is object storage, the caller was given it, and what
     * it was given still resolves to something once the connection's own limits apply. The listing
     * and the per-call gate ask this one question, so they cannot disagree about a connection.
     */
    public boolean reaches(ToolCaller caller, ConnectionAccess access) {
        return ConnectorGuard.isObjectStorage(access.connection().getConnector())
                && scopesOf(caller).covers(access.connection().getId())
                && !effectiveGrant(caller, access).isEmpty();
    }

    public boolean reaches(ConnectionAccess access) {
        return reaches(caller(), access);
    }

    /**
     * Whether {@code bucket} is inside what the caller was granted on {@code connectionId}, for a
     * tool that resolves ownership itself rather than through {@link #authorize}. A caller scoped to
     * another connection or bucket is refused; an unrestricted one, or one scoped to the connection
     * without naming buckets, covers every bucket.
     */
    public boolean coversBucket(ToolCaller caller, UUID connectionId, String bucket) {
        Grant grant = scopesOf(caller).grantFor(connectionId);
        return grant.grantedBuckets().map(granted -> granted.contains(bucket)).orElse(true);
    }

    public boolean coversBucket(UUID connectionId, String bucket) {
        return coversBucket(caller(), connectionId, bucket);
    }

    /**
     * The gateway this call may drive, once the caller allows {@code required}. It arrives already
     * narrowed to the connection's {@code bucketPath}, for a recipient to the scopes they were
     * granted, and to the caller's own operations, so a tool cannot reach past any of them by naming
     * a bucket. {@code bucket} decides nothing: one client serves every bucket the connection reaches.
     */
    public StorageGateway authorize(ToolCaller caller, Set<FileOperation> required, UUID connectionId, String bucket) {
        return gatewayFor(caller, authorizeConnection(caller, required, connectionId), bucket);
    }

    public StorageGateway authorize(Set<FileOperation> required, UUID connectionId, String bucket) {
        return authorize(caller(), required, connectionId, bucket);
    }

    /** {@link #authorize(ToolCaller, Set, UUID, String)} for a caller already holding the access. */
    public StorageGateway gatewayFor(ToolCaller caller, ConnectionAccess access, String bucket) {
        return s3ClientProvider.getStorageGateway(access, callerGrantFor(caller, access), operationsOf(caller), bucket);
    }

    public StorageGateway gatewayFor(ConnectionAccess access, String bucket) {
        return gatewayFor(caller(), access, bucket);
    }

    /** What the connection's provider honours on a PUT; see {@link S3ClientProvider#capabilitiesOf}. */
    public ProviderCapabilities capabilitiesOf(ConnectionAccess access) {
        return s3ClientProvider.capabilitiesOf(access.connection());
    }

    /**
     * What this call may reach: the caller's own scope narrowed by the connection's. Public because
     * the listing reports the scope the caller can actually open, not the one stored on the row.
     */
    public Grant effectiveGrant(ToolCaller caller, ConnectionAccess access) {
        return access.effectiveGrant(callerGrantFor(caller, access));
    }

    public Grant effectiveGrant(ConnectionAccess access) {
        return effectiveGrant(caller(), access);
    }

    private Grant callerGrantFor(ToolCaller caller, ConnectionAccess access) {
        return scopesOf(caller).grantFor(access.connection().getId());
    }
}
