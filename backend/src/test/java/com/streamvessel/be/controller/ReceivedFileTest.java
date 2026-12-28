package com.streamvessel.be.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.web.server.ResponseStatusException;

class ReceivedFileTest {

    @Test
    void holdsTheBodyUntilClosed() throws IOException {
        Path path;
        try (ReceivedFile file = ReceivedFile.from(requestWith("hello".getBytes()))) {
            path = file.path();
            assertThat(file.size()).isEqualTo(5);
            try (var content = file.open()) {
                assertThat(content.readAllBytes()).isEqualTo("hello".getBytes());
            }
        }
        assertThat(path).doesNotExist();
    }

    @Test
    void takesAFileOfExactlyTheCap() throws IOException {
        try (ReceivedFile file = ReceivedFile.from(requestWith(new byte[(int) ReceivedFile.MAX_BYTES]))) {
            assertThat(file.size()).isEqualTo(ReceivedFile.MAX_BYTES);
        }
    }

    @Test
    void refusesADeclaredLengthOverTheCap() {
        assertRefused(requestWith(new byte[(int) ReceivedFile.MAX_BYTES + 1]));
    }

    /** A chunked body declares no length. */
    @Test
    void refusesABodyThatRunsOverTheCapWithoutADeclaredLength() {
        assertRefused(new MockHttpServletRequest() {
            {
                setContent(new byte[(int) ReceivedFile.MAX_BYTES + 1]);
            }

            @Override
            public long getContentLengthLong() {
                return -1;
            }
        });
    }

    private static MockHttpServletRequest requestWith(byte[] body) {
        var request = new MockHttpServletRequest();
        request.setContent(body);
        return request;
    }

    private static void assertRefused(MockHttpServletRequest request) {
        assertThatThrownBy(() -> ReceivedFile.from(request))
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        refusal -> assertThat(refusal.getStatusCode()).isEqualTo(HttpStatus.CONTENT_TOO_LARGE));
    }
}
