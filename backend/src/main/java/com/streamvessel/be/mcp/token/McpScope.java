package com.streamvessel.be.mcp.token;

import java.util.Locale;

/**
 * The old file tiers, kept as shorthands: {@code mcp:read}, {@code mcp:write} and {@code mcp:full}
 * stay OAuth scopes for good, and the token API still takes {@code scope}. Neither is a permission of
 * its own any more; each names a set of {@link FilePermission}s. Never stored: V052 rewrote
 * {@code mcp_access_token.scope} to hold the permissions.
 */
public enum McpScope {
    READ,
    WRITE,
    FULL;

    /**
     * The permissions this shorthand stands for, and what V052 rewrote each stored tier to. Named
     * one by one: {@code mcp:full} is today's four and never the history permissions, which are
     * granted only when asked for by name.
     */
    public FilePermissions filePermissions() {
        return switch (this) {
            case READ -> FilePermissions.of(FilePermission.LIST, FilePermission.OPEN);
            case WRITE -> FilePermissions.of(FilePermission.LIST, FilePermission.OPEN, FilePermission.WRITE);
            case FULL ->
                FilePermissions.of(
                        FilePermission.LIST,
                        FilePermission.OPEN,
                        FilePermission.WRITE,
                        FilePermission.REPLACE_AND_DELETE);
        };
    }

    /** The same tier as an OAuth scope, {@code mcp:read} and so on. */
    public String oauthScope() {
        return "mcp:" + name().toLowerCase(Locale.ROOT);
    }

    /** The tier an OAuth scope names, or null for a scope that is not one of ours. */
    public static McpScope fromOAuthScope(String scope) {
        for (McpScope tier : values()) {
            if (tier.oauthScope().equals(scope)) {
                return tier;
            }
        }
        return null;
    }
}
