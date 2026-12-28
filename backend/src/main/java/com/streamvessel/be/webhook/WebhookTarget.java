package com.streamvessel.be.webhook;

/**
 * A checked target URL. {@code host} is the approval key: lowercased, with its port when not
 * 443.
 */
public record WebhookTarget(String url, String host) {}
