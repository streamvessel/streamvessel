package com.streamvessel.be.service.account;

/**
 * How a connection whose provider tokens the backend holds was granted, for display: {@code kind}
 * is the provider's own word (Zoom: {@code personal} or {@code company}), {@code status} is
 * {@code active} or {@code revoked}.
 */
public record ConnectionGrant(String kind, String status) {}
