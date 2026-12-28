package com.streamvessel.be.mcp.audit;

/** Who made a tool call, as {@code audit_log.caller_kind} stores it. Persisted by name. */
public enum CallerKind {
    /** A personal MCP token or an OAuth connection; the row names it in {@code token_id}. */
    MCP_TOKEN,
    /** The signed-in user's assistant; the row has no token. */
    ASSISTANT
}
