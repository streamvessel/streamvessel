package com.streamvessel.be.util;

/** RFC 7230 tokens: what an HTTP header name, or an S3 user-metadata key, may contain. */
public final class HttpTokens {

    public static final String TOKEN = "[!#$%&'*+\\-.^_`|~0-9A-Za-z]+";

    private HttpTokens() {}
}
