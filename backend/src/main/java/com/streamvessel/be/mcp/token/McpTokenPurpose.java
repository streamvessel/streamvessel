package com.streamvessel.be.mcp.token;

/**
 * Where a token is listed and which dialog defaults it uses: an AI agent's on the MCP page, an
 * app's (n8n) on the Automations page. Grants nothing; access comes from the file permissions, the automations
 * permission and the places. Persisted by name.
 */
public enum McpTokenPurpose {
    AGENT,
    AUTOMATION
}
