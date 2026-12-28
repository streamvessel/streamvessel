package com.streamvessel.be.assistant.aiservice.dto;

/** The test message was answered with a tool call, by {@code model}. */
public record AiServiceTestResult(boolean toolsSupported, String model) {}
