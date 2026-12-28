package com.streamvessel.be.service.storage.azure;

import java.io.InputStream;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.TreeMap;

/** One request to the Blob service, before anything signs it. Header names are lowercase. */
final class AzureRequest {

    final String method;
    final String container;
    final String blob;
    final Map<String, String> query = new LinkedHashMap<>();
    final Map<String, String> headers = new TreeMap<>();
    InputStream body;
    long bodyLength;
    boolean slow;
    boolean unbounded;

    private AzureRequest(String method, String container, String blob) {
        this.method = method;
        this.container = container;
        this.blob = blob;
    }

    static AzureRequest account(String method) {
        return new AzureRequest(method, null, null);
    }

    static AzureRequest container(String method, String container) {
        return new AzureRequest(method, container, null).query("restype", "container");
    }

    static AzureRequest blob(String method, String container, String blob) {
        return new AzureRequest(method, container, blob);
    }

    AzureRequest query(String name, String value) {
        if (value != null) {
            query.put(name, value);
        }
        return this;
    }

    AzureRequest header(String name, String value) {
        if (value != null) {
            headers.put(name, value);
        }
        return this;
    }

    AzureRequest headers(Map<String, String> more) {
        more.forEach(this::header);
        return this;
    }

    /** Moves bytes, or makes Azure move them, so it may take minutes with nothing wrong. */
    AzureRequest slow() {
        this.slow = true;
        return this;
    }

    /** No limit on the whole call: how long it takes is up to the sender of a relayed body. Each read of
     *  the answer still times out. */
    AzureRequest unbounded() {
        this.unbounded = true;
        return this;
    }

    /** Read once, so a request with a body is never sent a second time. The caller closes it. */
    AzureRequest body(InputStream content, long length) {
        this.body = content;
        this.bodyLength = length;
        return this;
    }
}
