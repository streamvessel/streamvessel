package com.streamvessel.be.assistant.aiservice;

import tools.jackson.databind.JsonNode;

/** One tool call the model made: its id, the tool's name, and the arguments as JSON. */
public record ToolCall(String id, String name, JsonNode arguments) {}
