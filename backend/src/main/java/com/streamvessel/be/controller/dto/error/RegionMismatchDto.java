package com.streamvessel.be.controller.dto.error;

/**
 * What a wrong-region refusal said, for the client to tell the user which region to use.
 * {@code signedRegion} is null when the provider did not name the one it refused.
 */
public record RegionMismatchDto(String signedRegion, String expectedRegion) {}
