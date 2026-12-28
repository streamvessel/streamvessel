package com.streamvessel.be.service.storage;

/**
 * A provider's refusal of a request signed for the wrong region. {@code signedRegion} is the one
 * the request used, when the refusal names it, and {@code expectedRegion} the one it asked for;
 * both are plain region names, checked before this is built.
 */
public record RegionMismatch(String signedRegion, String expectedRegion) {}
