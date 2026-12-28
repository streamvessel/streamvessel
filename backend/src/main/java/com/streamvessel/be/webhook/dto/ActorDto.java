package com.streamvessel.be.webhook.dto;

import java.util.UUID;

/**
 * Who acted on an automation, e.g. created it, revealed its secret or changed its header.
 *
 * @param tokenId the MCP token's id; null for a web session
 * @param name    the token's name or the OAuth client's ({@code "n8n"}, {@code "Claude"}); null for a
 *                web session, which the UI shows as "You"
 */
public record ActorDto(ActorType type, UUID tokenId, String name) {}
