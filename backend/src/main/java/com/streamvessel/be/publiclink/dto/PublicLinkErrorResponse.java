package com.streamvessel.be.publiclink.dto;

/** A public link refused: {@code error} is one of the codes in {@code PublicLinkException}. */
public record PublicLinkErrorResponse(String error) {}
