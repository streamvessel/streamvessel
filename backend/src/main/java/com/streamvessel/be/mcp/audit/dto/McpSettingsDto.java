package com.streamvessel.be.mcp.audit.dto;

import jakarta.validation.constraints.NotNull;

/** The account's MCP settings. Today only whether its tool calls are written to the audit log. */
public record McpSettingsDto(@NotNull Boolean auditLogEnabled) {}
