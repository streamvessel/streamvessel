package com.streamvessel.be.controller;

import com.streamvessel.be.util.CachedBodyRequest;
import jakarta.servlet.*;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.concurrent.Semaphore;

/**
 * Answers 413 before anything parses the body, and 503 before anything buffers it.
 *
 * <p>Nothing else bounds a JSON body: the multipart limits engage only on multipart/*, Tomcat's
 * post-size cap only on form encoding, and Jackson's maxDocumentLength is unlimited by default. A
 * declared Content-Length is checked first; a chunked body has none, so the read itself is bounded.
 *
 * <p>Size alone bounds one request, not the sum of them. A report costs several times its own size
 * in transient heap (this buffer, the converter's copy, the decoded string, then base64 in the mail
 * body — and for a report that is actually notified, an indented second copy and its base64 too)
 * and nothing else limits how many are in flight: virtual threads mean the request pool is not
 * a ceiling, and every rate limit runs after the body is already buffered, so even a request headed
 * for a 429 pays in full. A permit taken here, before the read, is what turns that into a refusal
 * instead of an OOM on a 512 MB instance.
 */
public class ConnectionReportSizeLimitFilter implements Filter {

    /** One read's worth, for a chunked body that declares no length to grow from. */
    private static final int UNDECLARED_LENGTH_BUFFER = 8192;

    private final int maxBytes;
    private final Semaphore inFlight;

    public ConnectionReportSizeLimitFilter(int maxBytes, int maxConcurrent) {
        this.maxBytes = maxBytes;
        this.inFlight = new Semaphore(maxConcurrent);
    }

    @Override
    public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain)
            throws IOException, ServletException {
        HttpServletRequest httpRequest = (HttpServletRequest) request;
        HttpServletResponse httpResponse = (HttpServletResponse) response;

        if (!inFlight.tryAcquire()) {
            FilterRefusal.answer(httpResponse, HttpServletResponse.SC_SERVICE_UNAVAILABLE, "busy");
            return;
        }
        try {
            if (httpRequest.getContentLengthLong() > maxBytes) {
                reject(httpResponse);
                return;
            }

            byte[] body = readBounded(httpRequest);
            if (body == null) {
                reject(httpResponse);
                return;
            }
            chain.doFilter(new CachedBodyRequest(httpRequest, body), response);
        } finally {
            // In a finally: a leaked permit would not fail one request, it would shrink the
            // endpoint's capacity for the life of the process.
            inFlight.release();
        }
    }

    /**
     * Closes the stream without draining it, deliberately: over the cap we stop reading and let
     * Tomcat abort the connection. Draining would mean reading the whole of an attacker's body —
     * exactly the cost this refusal exists to avoid.
     *
     * @return the body, or null once it exceeds the cap — the remainder is never buffered.
     */
    private byte[] readBounded(HttpServletRequest request) throws IOException {
        // Presized: the default 32 bytes doubles its way to 256 KB, copying about another buffer's
        // worth on the way. A declared length was checked against the cap above, so it is bounded.
        long declared = request.getContentLengthLong();
        ByteArrayOutputStream buffer =
                new ByteArrayOutputStream(declared > 0 ? (int) declared : UNDECLARED_LENGTH_BUFFER);
        byte[] chunk = new byte[UNDECLARED_LENGTH_BUFFER];
        try (ServletInputStream in = request.getInputStream()) {
            int read;
            while ((read = in.read(chunk)) != -1) {
                if (buffer.size() + read > maxBytes) {
                    return null;
                }
                buffer.write(chunk, 0, read);
            }
        }
        return buffer.toByteArray();
    }

    private void reject(HttpServletResponse response) throws IOException {
        FilterRefusal.answer(response, HttpServletResponse.SC_REQUEST_ENTITY_TOO_LARGE, "too_large");
    }
}
