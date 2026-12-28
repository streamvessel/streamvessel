package com.streamvessel.be.service.storage;

import java.net.URI;

/**
 * The endpoint fields a connection carries — the S3 service endpoint and the STS endpoint — accept
 * a scheme-less host, so both must be read the same way, in one place.
 */
public final class Endpoints {

    private Endpoints() {}

    /** @throws IllegalArgumentException if the value is not a URI at all */
    public static URI toUri(String endpoint) {
        String withScheme = endpoint.contains("://") ? endpoint : "https://" + endpoint;
        return URI.create(withScheme);
    }
}
