package com.streamvessel.be.service.storage;

/**
 * One key the backend refused inside an otherwise successful bulk delete. DeleteObjects answers
 * HTTP 200 and lists its refusals in the body rather than failing the call, so a refusal never
 * arrives as a {@link StorageException} — this is the only shape it has.
 */
public record DeleteFailure(String key, String code, String message) {}
