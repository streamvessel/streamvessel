package com.streamvessel.be.service.storage;

import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import software.amazon.awssdk.http.Abortable;

/**
 * Streamed object body plus its length. The {@code content} stream holds the connection, and the
 * caller must close it.
 *
 * @param onRelease run once, from {@link #close()} or {@link #abort()}: it returns the read's
 *     {@link LeasedClient}, held past the call because the body is read after it. A no-op except
 *     in {@link V2StorageGateway}.
 */
public record StoredObjectContent(InputStream content, long contentLength, Runnable onRelease)
        implements AutoCloseable {

    public StoredObjectContent(InputStream content, long contentLength) {
        this(content, contentLength, () -> {});
    }

    @Override
    public void close() throws IOException {
        try {
            content.close();
        } finally {
            onRelease.run();
        }
    }

    /**
     * The body as a stream whose {@code close} releases this content too, for a handler that hands
     * the stream on and never sees this record again.
     */
    public InputStream releasingOnClose() {
        return new FilterInputStream(content) {
            @Override
            public void close() throws IOException {
                StoredObjectContent.this.close();
            }
        };
    }

    /**
     * Releases the body without draining the rest of it: {@link #close()} reads the
     * remainder so the connection can be pooled, so stopping after 256KB of a 4GB object still
     * transfers 4GB. Callers that stop early must abort instead.
     */
    public void abort() throws IOException {
        if (content instanceof Abortable abortable) {
            try {
                abortable.abort();
            } finally {
                onRelease.run();
            }
            return;
        }
        close();
    }
}
