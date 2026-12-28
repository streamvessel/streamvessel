package com.streamvessel.be.email;

/**
 * One file on an outgoing message.
 *
 * @param content raw bytes; the provider adapter is responsible for any transport encoding
 */
public record Attachment(String filename, String contentType, byte[] content) {}
