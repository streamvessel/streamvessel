package com.streamvessel.be.publiclink.dto;

/** The grant a password bought: send it back as {@code X-Link-Grant}. Empty for a link without a password. */
public record UnlockResponse(String grant) {}
