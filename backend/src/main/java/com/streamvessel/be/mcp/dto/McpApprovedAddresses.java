package com.streamvessel.be.mcp.dto;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * The hosts the user approved for sending, and the page where they approve more.
 *
 * @param approvalUrl the web app's Automations page; only the user, signed in there, approves a host
 */
public record McpApprovedAddresses(List<Address> addresses, String approvalUrl) {

    public record Address(UUID id, String host, Instant approvedAt, long automations, long inactiveAutomations) {}
}
