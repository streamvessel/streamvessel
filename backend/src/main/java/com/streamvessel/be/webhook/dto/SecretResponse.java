package com.streamvessel.be.webhook.dto;

import java.time.Instant;

/**
 * A revealed or just-rotated signing secret. Only reveal and rotate return it, never a listing or
 * a detail response.
 *
 * @param previousSecretValidUntil the old secret also signs until then; null outside the 24-hour
 *                                 rotation overlap
 */
public record SecretResponse(String secret, Instant previousSecretValidUntil) {}
