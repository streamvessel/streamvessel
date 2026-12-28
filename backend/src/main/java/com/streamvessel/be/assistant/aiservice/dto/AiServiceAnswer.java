package com.streamvessel.be.assistant.aiservice.dto;

/** What the AI service said: its HTTP status and its own words. */
public record AiServiceAnswer(int status, String message) {}
