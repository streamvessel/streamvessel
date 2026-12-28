package com.streamvessel.be.recording;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;

/**
 * An open recording download. {@code status} is 200 or, for a range, 206; a header the provider
 * did not send is null ({@code contentLength} -1). The caller closes it.
 */
public record RecordingDownload(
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
