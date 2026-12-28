package com.streamvessel.be.mcp.token;

/**
 * One of the four things a token may be allowed to do with files. None includes another; the web
 * app's presets tick several. Persisted by name in {@code mcp_access_token.scope}.
 */
public enum FilePermission {
    /** List files: names, sizes, dates, search by name, total a folder. */
    LIST("files:list", "List files"),
    /** Open files: content, metadata, download links. */
    OPEN("files:read", "Open files"),
    /** Write files: create new files only. */
    WRITE("files:write", "Write files"),
    /** Replace and delete: delete a file; with {@link #WRITE}, overwrite one or edit its metadata. */
    REPLACE_AND_DELETE("files:delete", "Replace and delete");

    private final String oauthScope;
    private final String label;

    FilePermission(String oauthScope, String label) {
        this.oauthScope = oauthScope;
        this.label = label;
    }

    /** The name the web app shows, which a refusal repeats so the user finds the switch. */
    public String label() {
        return label;
    }

    /** The OAuth scope that asks for this permission alone. */
    public String oauthScope() {
        return oauthScope;
    }

    /** The permission an OAuth scope names, or null for a scope that is not a {@code files:} one. */
    public static FilePermission fromOAuthScope(String scope) {
        for (FilePermission permission : values()) {
            if (permission.oauthScope.equals(scope)) {
                return permission;
            }
        }
        return null;
    }
}
