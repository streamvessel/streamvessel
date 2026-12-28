package com.streamvessel.be.controller;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import org.springframework.http.HttpStatus;
import org.springframework.util.StreamUtils;
import org.springframework.web.server.ResponseStatusException;

/**
 * A request body that is one file, held in a temp file until closed.
 *
 * It is received whole before the storage is asked anything, so a slow upload holds no storage
 * connection. The container drops the connection when an answer leaves a large body unread, and the
 * client would never see that answer, so the rest of a file over the cap is read too, and thrown
 * away, up to {@link #MAX_DISCARDED_BYTES}.
 */
record ReceivedFile(Path path, long size) implements AutoCloseable {

    static final long MAX_BYTES = 20L * 1024 * 1024;
    private static final long MAX_DISCARDED_BYTES = 2 * MAX_BYTES;

    static ReceivedFile from(HttpServletRequest request) throws IOException {
        if (request.getContentLengthLong() > MAX_BYTES) {
            throw tooLarge(request.getInputStream());
        }
        Path path = Files.createTempFile("received-file", null);
        try (OutputStream file = Files.newOutputStream(path)) {
            InputStream body = request.getInputStream();
            // A chunked body declares no length, so the bytes are counted too: at most one past the cap.
            long size = StreamUtils.copyRange(body, file, 0, MAX_BYTES);
            if (size > MAX_BYTES) {
                throw tooLarge(body);
            }
            return new ReceivedFile(path, size);
        } catch (IOException | RuntimeException failure) {
            Files.deleteIfExists(path);
            throw failure;
        }
    }

    InputStream open() throws IOException {
        return Files.newInputStream(path);
    }

    @Override
    public void close() throws IOException {
        Files.deleteIfExists(path);
    }

    private static ResponseStatusException tooLarge(InputStream rest) throws IOException {
        StreamUtils.copyRange(rest, OutputStream.nullOutputStream(), 0, MAX_DISCARDED_BYTES - 1);
        return new ResponseStatusException(HttpStatus.CONTENT_TOO_LARGE, "The file is over 20 MB");
    }
}
