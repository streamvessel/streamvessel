package com.streamvessel.be.webex.api;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;

/**
 * An open download of a temporary link. {@code status} is 200 or, for a range, 206; a header the
 * host did not send is null ({@code contentLength} -1). The caller closes it.
 */
public record WebexDownload(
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

    /** The whole file's size from a {@code Content-Range}, or from the length of a full answer; -1 when neither says. */
    public long totalSize() {
        if (contentRange != null) {
            int slash = contentRange.lastIndexOf('/');
            if (slash >= 0) {
                try {
                    return Long.parseLong(contentRange.substring(slash + 1).trim());
                } catch (NumberFormatException e) {
                    return -1;
                }
            }
        }
        return status == 200 ? contentLength : -1;
    }
}
