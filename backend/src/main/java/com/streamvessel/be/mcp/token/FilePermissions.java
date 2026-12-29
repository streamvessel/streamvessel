package com.streamvessel.be.mcp.token;

import com.streamvessel.be.service.storage.FileOperation;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.EnumSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;

/**
 * What one token may do with files: the permissions it was given, none of which includes another
 * (see the MCP design note, File permissions). {@link #operations} is the one place permissions turn
 * into what a call may do.
 */
public record FilePermissions(Set<FilePermission> granted) {

    /**
     * The four permissions on files as they are now: what {@code mcp:full}, a consent request naming
     * none of ours, the web session and the assistant hold. Never the two history permissions,
     * which are granted only by name.
     */
    public static final FilePermissions ON_CURRENT_FILE =
            of(FilePermission.LIST, FilePermission.OPEN, FilePermission.WRITE, FilePermission.REPLACE_AND_DELETE);

    public FilePermissions {
        granted = Collections.unmodifiableSet(
                granted.isEmpty() ? EnumSet.noneOf(FilePermission.class) : EnumSet.copyOf(granted));
    }

    public static FilePermissions of(FilePermission... permissions) {
        return of(Arrays.asList(permissions));
    }

    public static FilePermissions of(Collection<FilePermission> permissions) {
        Set<FilePermission> granted = EnumSet.noneOf(FilePermission.class);
        granted.addAll(permissions);
        return new FilePermissions(granted);
    }

    /** True when nothing is granted, which a mint and a consent refuse. */
    public boolean isEmpty() {
        return granted.isEmpty();
    }

    public boolean holds(FilePermission permission) {
        return granted.contains(permission);
    }

    /** What a call holding these permissions may do: each operation whose permissions are all held. */
    public Set<FileOperation> operations() {
        Set<FileOperation> operations = EnumSet.noneOf(FileOperation.class);
        for (FileOperation operation : GRANTABLE) {
            if (granted.containsAll(neededFor(operation))) {
                operations.add(operation);
            }
        }
        return operations;
    }

    public boolean allows(FileOperation operation) {
        return GRANTABLE.contains(operation) && granted.containsAll(neededFor(operation));
    }

    /** The operations a key's permissions can grant: every one. */
    private static final Set<FileOperation> GRANTABLE = FileOperation.all();

    /** The one table of which permissions each operation needs. */
    public static List<FilePermission> neededFor(FileOperation operation) {
        return switch (operation) {
            case LIST -> List.of(FilePermission.LIST);
            case OPEN -> List.of(FilePermission.OPEN);
            case WRITE -> List.of(FilePermission.WRITE);
            case REPLACE -> List.of(FilePermission.WRITE, FilePermission.REPLACE_AND_DELETE);
            case DELETE -> List.of(FilePermission.REPLACE_AND_DELETE);
            case HISTORY -> List.of(FilePermission.HISTORY);
            case PURGE -> List.of(FilePermission.PURGE_HISTORY);
        };
    }

    /**
     * The union of what OAuth scopes name, {@code files:} scopes and {@code mcp:} shorthands alike;
     * empty when none of them is ours. Every scope of ours names something, so a present answer is
     * never an empty set.
     */
    public static Optional<FilePermissions> fromOAuthScopes(Collection<String> scopes) {
        Set<FilePermission> union = EnumSet.noneOf(FilePermission.class);
        for (String scope : scopes) {
            FilePermission permission = FilePermission.fromOAuthScope(scope);
            if (permission != null) {
                union.add(permission);
            }
            McpScope shorthand = McpScope.fromOAuthScope(scope);
            if (shorthand != null) {
                union.addAll(shorthand.filePermissions().granted());
            }
        }
        return union.isEmpty() ? Optional.empty() : Optional.of(new FilePermissions(union));
    }

    /** One {@code files:} scope per permission held, in declaration order. */
    public List<String> oauthScopes() {
        return granted.stream().map(FilePermission::oauthScope).toList();
    }

    /** True when every permission here is also in {@code ceiling}. */
    public boolean within(FilePermissions ceiling) {
        return ceiling.granted.containsAll(granted);
    }

    /**
     * The highest old tier whose shorthand set these permissions include; null when none does, as for
     * a write-only token. The history permissions are no tier's, so they change nothing here.
     * Answered as the token API's {@code scope} field for a client that still reads it.
     */
    public McpScope nearestTier() {
        for (McpScope tier : List.of(McpScope.FULL, McpScope.WRITE, McpScope.READ)) {
            if (tier.filePermissions().within(this)) {
                return tier;
            }
        }
        return null;
    }
}
