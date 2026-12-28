package com.streamvessel.be.zoom.api;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;

/**
 * An open recording download. {@code status} is 200 or, for a range, 206; a header Zoom's CDN did
 * not send is null ({@code contentLength} -1). The caller closes it.
 */
public record ZoomDownload(
        int status, InputStream body, String contentType, long contentLength, String contentRange, Closeable onClose)
        implements Closeable {

    @Override
    public void close() throws IOException {
        try {
            body.close();
        } finally {
            onClose.close();
        }
    }
}
