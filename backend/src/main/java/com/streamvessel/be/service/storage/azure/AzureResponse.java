package com.streamvessel.be.service.storage.azure;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Optional;
import software.amazon.awssdk.http.AbortableInputStream;
import software.amazon.awssdk.http.SdkHttpResponse;

/** An accepted request's answer. Its body is live: whoever holds the answer closes it. */
record AzureResponse(SdkHttpResponse http, AbortableInputStream body) implements AutoCloseable {

    static AbortableInputStream noBody() {
        return AbortableInputStream.create(new ByteArrayInputStream(new byte[0]));
    }

    int status() {
        return http.statusCode();
    }

    String header(String name) {
        return http.firstMatchingHeader(name).orElse(null);
    }

    long contentLength() {
        return Optional.ofNullable(header("Content-Length"))
                .map(Long::parseLong)
                .orElse(-1L);
    }

    @Override
    public void close() {
        try {
            body.close();
        } catch (IOException e) {
            body.abort();
        }
    }
}
