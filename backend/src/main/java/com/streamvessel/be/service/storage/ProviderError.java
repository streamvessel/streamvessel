package com.streamvessel.be.service.storage;

/** A provider's error answer: its HTTP status, and its own message, or null when it sent none. */
public record ProviderError(int status, String message) {}
