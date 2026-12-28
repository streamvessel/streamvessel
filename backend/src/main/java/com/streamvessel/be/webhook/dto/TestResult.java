package com.streamvessel.be.webhook.dto;

import java.util.UUID;

/**
 * What the target answered to a test. A test sends the newest matching file as a real
 * {@code object.created}, or an {@code automation.test} event with no file when nothing matches.
 *
 * @param deliveryId null for a draft test, which belongs to no automation
 * @param key        the file sent; null when nothing matched
 * @param statusCode the target's HTTP status; null when it never answered
 * @param reason     the status's reason, or why nothing answered ({@code timed out after 10 s})
 * @param delivered  true when the target answered 2xx
 */
public record TestResult(
        UUID deliveryId, String key, Integer statusCode, String reason, long durationMs, boolean delivered) {}
