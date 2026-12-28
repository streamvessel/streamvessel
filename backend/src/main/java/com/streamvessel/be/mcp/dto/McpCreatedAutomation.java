package com.streamvessel.be.mcp.dto;

/**
 * A new automation.
 *
 * @param secret        generated; null when the caller gave its own or turned the signature off
 * @param approvalUrl   where the user approves the destination; null when it is already approved
 */
public record McpCreatedAutomation(McpAutomation automation, String secret, String approvalUrl) {}
