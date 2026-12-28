/** The account's MCP settings, as the server's `/api/mcp/settings` answers them. */
export interface McpSettings {
    /** Whether the account's MCP tool calls are written to its audit log. On by default. */
    auditLogEnabled: boolean;
}
