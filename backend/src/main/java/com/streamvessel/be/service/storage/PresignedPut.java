package com.streamvessel.be.service.storage;

import java.util.Map;

/**
 * A presigned PUT and the headers the SDK signed into it, {@code Host} aside. The uploader must send
 * exactly these: a signed header that is missing or different fails the signature.
 */
public record PresignedPut(String url, Map<String, String> headers) {}
