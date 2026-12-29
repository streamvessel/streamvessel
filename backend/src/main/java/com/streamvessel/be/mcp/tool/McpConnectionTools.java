package com.streamvessel.be.mcp.tool;

import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpStorageErrors;
import com.streamvessel.be.mcp.ToolCaller;
import com.streamvessel.be.mcp.dto.McpConnection;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.FileOperation;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Stream;
import lombok.RequiredArgsConstructor;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.McpToolParam;
import org.springframework.stereotype.Component;

@Component
@RequiredArgsConstructor
public class McpConnectionTools {

    private final McpCallContext callContext;
    private final S3ConnectionService s3ConnectionService;
    private final ConnectionShareService connectionShareService;

    @McpTool(
            name = "list_connections",
            description = "Lists the storage connections available to this token — the user's own "
                    + "and any shared with them. Start here: every other tool needs a connectionId "
                    + "from this list, and each entry carries the bucketPath it is limited to.",
            // destructiveHint defaults to true; left unset a read tool advertises itself as destructive.
            annotations =
                    @McpTool.McpAnnotations(
                            title = "List storage connections",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public List<McpConnection> listConnections() {
        return listConnections(callContext.caller());
    }

    /** {@link #listConnections} for a caller passed explicitly. */
    public List<McpConnection> listConnections(ToolCaller caller) {
        // The permissions gate reads no row; resolving the user does, so it belongs inside the wrapper
        // with every other read. Null connectionId: this tool lists across all of them.
        Long userId = callContext.requireOperations(caller, Set.of());
        return McpStorageErrors.mapped(userId, null, () -> {
            User user = callContext.requireUser(caller, Set.of());
            return Stream.concat(ownedEntries(caller, user), receivedEntries(caller, user))
                    .toList();
        });
    }

    private Stream<McpConnection> ownedEntries(ToolCaller caller, User user) {
        return s3ConnectionService.getConnections(user.getId()).stream()
                .map(ConnectionAccess::asOwner)
                .flatMap(access -> reachable(caller, access))
                .map(entry -> McpConnection.owned(entry.access().connection(), entry.root(), heldOn(caller, entry)));
    }

    /**
     * Connections shared with the caller, not opt-in as they are over REST: an agent has no query
     * parameter, and a tool argument it must know to pass is one it will not pass.
     */
    private Stream<McpConnection> receivedEntries(ToolCaller caller, User user) {
        return connectionShareService.findReceived(user).stream()
                .flatMap(shared -> reachable(
                                caller,
                                ConnectionAccess.asRecipient(shared.connection(), shared.grant(), shared.shares()))
                        .map(entry -> McpConnection.shared(shared, entry.root(), heldOn(caller, entry))));
    }

    /**
     * The entry for one connection, or nothing when this token does not reach it. Asked of
     * {@link McpCallContext#reaches}, the same question the per-call gate asks, so the listing and
     * a direct call cannot disagree about a row. Absent rather than shown as an entry every call
     * refuses, the rule an inert share already follows.
     */
    private Stream<Entry> reachable(ToolCaller caller, ConnectionAccess access) {
        if (!callContext.reaches(caller, access)) {
            return Stream.empty();
        }
        return Stream.of(new Entry(access, callContext.effectiveGrant(caller, access)));
    }

    /** One connection with the grant this token holds on it, alongside the access it was read from. */
    private record Entry(ConnectionAccess access, Grant grant) {

        /** The single {@code bucket/prefix/} this token opens at, or null when it spans several. */
        String root() {
            return grant.bucketPath().orElse(null);
        }
    }

    /**
     * The most this call may do anywhere on the connection: what both the token and the grant
     * allow, HISTORY and PURGE included where the grant's history and the token both hold them.
     * Both are needed — the grant of a whole-account token allows everything whatever the token's
     * permissions, and the token's permissions say nothing about a share that granted less.
     */
    private List<String> heldOn(ToolCaller caller, Entry entry) {
        Set<FileOperation> tokenOperations = callContext.operationsOf(caller);
        List<String> held = McpObjectTools.allowedOperations(entry.grant().highestPermission(), tokenOperations);
        // On Azure no tool reaches a file's history, so a permission for it would promise too much.
        if (held == null || ConnectorGuard.isAzure(entry.access().connection())) {
            return held;
        }
        return Stream.concat(
                        held.stream(),
                        entry.grant().highestHistory().operations().stream()
                                .filter(tokenOperations::contains)
                                .map(FileOperation::name))
                .toList();
    }

    @McpTool(
            name = "list_buckets",
            description = "Lists the buckets available on one connection.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "List buckets",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public List<String> listBuckets(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId) {
        return listBuckets(callContext.caller(), connectionId);
    }

    /** {@link #listBuckets} for a caller passed explicitly. */
    public List<String> listBuckets(ToolCaller caller, UUID connectionId) {
        Long userId = callContext.requireOperations(caller, Set.of());
        // From the composed grant, so this answers for the token and not just the connection: a
        // token scoped to one bucket must not be able to enumerate the others, which would leave
        // list_connections a partial description of what it reaches. An empty answer from
        // grantedBuckets means "every bucket the connection has", which only the connection knows.
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            ConnectionAccess access = callContext.authorizeConnection(caller, Set.of(), connectionId);
            return callContext
                    .effectiveGrant(caller, access)
                    .grantedBuckets()
                    .map(granted -> granted.stream().sorted().toList())
                    .orElseGet(() -> s3ConnectionService.getAccessibleBuckets(access));
        });
    }
}
