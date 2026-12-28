package com.streamvessel.be.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletInputStream;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

class ConnectionReportSizeLimitFilterTest {

    private static final int CAP = 32;
    private static final int CONCURRENCY = 4;

    /**
     * MockHttpServletRequest has no content-length setter — it derives the value from the content
     * itself. So a chunked request, which declares no length, has to be simulated by overriding the
     * accessors; without that the declared-length branch always fires and the bounded read is never
     * exercised by any test. The declared-length case overrides getInputStream() to fail the test
     * if it's ever called, proving the reject happens before any read rather than merely inferring
     * it from the chain never running.
     */
    private MockHttpServletRequest post(byte[] body, boolean declareLength) {
        MockHttpServletRequest request = declareLength
                ? new MockHttpServletRequest("POST", "/support/connection-report") {
                    @Override
                    public ServletInputStream getInputStream() {
                        throw new AssertionError("body must not be read when Content-Length already exceeds the cap");
                    }
                }
                : new MockHttpServletRequest("POST", "/support/connection-report") {
                    @Override
                    public int getContentLength() {
                        return -1;
                    }

                    @Override
                    public long getContentLengthLong() {
                        return -1;
                    }
                };
        request.setContent(body);
        return request;
    }

    @Test
    void rejectsOnDeclaredLengthWithoutReadingTheBody() throws Exception {
        MockHttpServletRequest request = post(new byte[CAP + 1], true);
        MockHttpServletResponse response = new MockHttpServletResponse();
        FilterChain chain = (req, res) -> {
            throw new AssertionError("the chain must not run for an oversized body");
        };

        new ConnectionReportSizeLimitFilter(CAP, CONCURRENCY).doFilter(request, response, chain);

        assertThat(response.getStatus()).isEqualTo(413);
        assertThat(response.getContentAsString()).contains("too_large");
    }

    /** The only test that reaches the counting read's reject path — see the post() javadoc. */
    @Test
    void rejectsAnOversizedChunkedBody() throws Exception {
        MockHttpServletRequest request = post(new byte[CAP + 1], false);
        MockHttpServletResponse response = new MockHttpServletResponse();
        FilterChain chain = (req, res) -> {
            throw new AssertionError("the chain must not run for an oversized body");
        };

        new ConnectionReportSizeLimitFilter(CAP, CONCURRENCY).doFilter(request, response, chain);

        assertThat(response.getStatus()).isEqualTo(413);
    }

    /**
     * The permit is taken before the body is read, so the guard bounds buffered heap rather than
     * merely concurrent handlers. Re-entering from inside the chain is a single-threaded way to
     * observe a second request arriving while the first still holds the only permit.
     */
    @Test
    void refusesWithFiveOhThreeWhileThePermitsAreHeld() throws Exception {
        ConnectionReportSizeLimitFilter filter = new ConnectionReportSizeLimitFilter(CAP, 1);
        MockHttpServletResponse first = new MockHttpServletResponse();
        MockHttpServletResponse second = new MockHttpServletResponse();

        filter.doFilter(
                post(new byte[CAP], false),
                first,
                (req, res) -> filter.doFilter(post(new byte[CAP], false), second, (a, b) -> {
                    throw new AssertionError("the refused request must not reach the chain");
                }));

        assertThat(first.getStatus()).isEqualTo(200);
        assertThat(second.getStatus()).isEqualTo(503);
        assertThat(second.getContentAsString()).contains("busy");
    }

    @Test
    void releasesThePermitAfterEveryOutcome() throws Exception {
        // A leaked permit would not fail a request — it would quietly shrink the endpoint's
        // capacity until it is a permanent 503, which is a worse outage than the one it prevents.
        ConnectionReportSizeLimitFilter filter = new ConnectionReportSizeLimitFilter(CAP, 1);
        FilterChain pass = (req, res) -> {};

        filter.doFilter(post(new byte[CAP], false), new MockHttpServletResponse(), pass);
        filter.doFilter(post(new byte[CAP + 1], true), new MockHttpServletResponse(), pass);
        assertThatThrownBy(
                        () -> filter.doFilter(post(new byte[CAP], false), new MockHttpServletResponse(), (req, res) -> {
                            throw new IllegalStateException("handler blew up");
                        }))
                .isInstanceOf(IllegalStateException.class);

        MockHttpServletResponse afterAll = new MockHttpServletResponse();
        filter.doFilter(post(new byte[CAP], false), afterAll, pass);
        assertThat(afterAll.getStatus()).isEqualTo(200);
    }

    @Test
    void passesABodyExactlyAtTheCapThroughIntact() throws Exception {
        byte[] body = "x".repeat(CAP).getBytes(StandardCharsets.UTF_8);
        MockHttpServletRequest request = post(body, false);
        MockHttpServletResponse response = new MockHttpServletResponse();
        StringBuilder seen = new StringBuilder();
        FilterChain chain =
                (req, res) -> seen.append(new String(req.getInputStream().readAllBytes(), StandardCharsets.UTF_8));

        new ConnectionReportSizeLimitFilter(CAP, CONCURRENCY).doFilter(request, response, chain);

        assertThat(response.getStatus()).isEqualTo(200);
        assertThat(seen.toString()).isEqualTo("x".repeat(CAP));
    }
}
