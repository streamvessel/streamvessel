package com.streamvessel.be.assistant.aiservice;

import java.util.UUID;

/**
 * The AI service one run calls. {@code sentTo} names who receives what the assistant reads, as the
 * cards say it: "Anthropic", "OpenAI", or a custom address's host.
 */
public record RunAiService(UUID id, String sentTo, AiServiceEndpoint endpoint) {}
