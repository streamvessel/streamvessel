package com.streamvessel.be.assistant.aiservice;

import tools.jackson.databind.JsonNode;

/** A tool the model may call, with the JSON Schema of its arguments. */
public record ToolSpec(String name, String description, JsonNode inputSchema) {}
