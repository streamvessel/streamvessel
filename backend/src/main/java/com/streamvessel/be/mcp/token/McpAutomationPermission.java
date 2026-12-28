package com.streamvessel.be.mcp.token;

/**
 * Whether a token may see or manage automations. Independent of its file permissions: neither implies the
 * other. Ordered {@code NONE < VIEW < MANAGE}. Persisted by name.
 */
public enum McpAutomationPermission {
    NONE,
    VIEW,
    MANAGE;

    public boolean allows(McpAutomationPermission required) {
        return ordinal() >= required.ordinal();
    }
}
