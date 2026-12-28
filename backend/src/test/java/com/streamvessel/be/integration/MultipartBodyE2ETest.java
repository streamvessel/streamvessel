package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.test.web.server.LocalServerPort;

/**
 * A multipart body reaches the disk only for a signed-in caller's save, and only up to the cap.
 * Each refusal is proved by announcing a 15 MB body, under the cap, sending 1 MB of it and still getting the
 * answer: a server that read the body first would wait for the rest and never answer.
 */
class MultipartBodyE2ETest extends AbstractS3E2ETest {

    private static final String BUCKET = "multipart-body-e2e";
    private static final String SAVE_PATH = "/api/s3/object/content";
    private static final String BOUNDARY = "e2e-boundary";
    private static final long ANNOUNCED_BYTES = 15L * 1024 * 1024;
    private static final int SENT_BYTES = 1024 * 1024;
    private static final int ANSWER_TIMEOUT_MILLIS = 5000;

    @LocalServerPort
    private int appPort;

    private UUID connectionId;
    private Session session;

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        Long userId = seedUser("multipart-body@test.com");
        connectionId = seedConnection(userId, "multipart-body");
        session = login("multipart-body@test.com");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "/public/links/x/unlock",
                "/auth/token/exchange",
                "/auth",
                "/nowhere",
                "/mcp",
                "/api/s3/connections",
                "/api/s3/object/content/more"
            })
    void anywhereButTheSaveIsRefusedUnread(String path) throws IOException {
        assertThat(statusBeforeTheBodyIsSent("POST", path, Map.of())).isEqualTo(415);
    }

    @Test
    void anotherMethodOnTheSavePathIsRefusedUnread() throws IOException {
        assertThat(statusBeforeTheBodyIsSent("PUT", SAVE_PATH, Map.of())).isEqualTo(415);
    }

    /** One file whose own type is multipart, such as a saved web page. The 404 is for the token. */
    @Test
    void aFileOnItsWayToAzureReachesTheRelay() throws IOException {
        assertThat(statusBeforeTheBodyIsSent("PUT", "/azure/blob/made-up", Map.of()))
                .isEqualTo(404);
    }

    @Test
    void anAnonymousSaveWithoutACsrfTokenIsRefusedUnread() throws IOException {
        assertThat(statusBeforeTheBodyIsSent("POST", SAVE_PATH, Map.of())).isEqualTo(403);
    }

    @Test
    void anAnonymousSaveWithACsrfTokenIsRefusedUnread() throws IOException {
        assertThat(statusBeforeTheBodyIsSent(
                        "POST", SAVE_PATH, Map.of("Cookie", "XSRF-TOKEN=token", "X-XSRF-TOKEN", "token")))
                .isEqualTo(401);
    }

    @Test
    void aSaveWithAnUnknownBearerIsRefusedUnread() throws IOException {
        assertThat(statusBeforeTheBodyIsSent("POST", SAVE_PATH, Map.of("Authorization", "Bearer svcs_unknown")))
                .isEqualTo(401);
    }

    @Test
    void aSignedInSaveOverTheCapIsRefused() {
        as(session)
                .multiPart("file", "big.txt", new byte[22 * 1024 * 1024], "text/plain")
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("key", "big.txt")
                .when()
                .post(SAVE_PATH)
                .then()
                .statusCode(413);
        assertThat(objectExists(BUCKET, "big.txt")).isFalse();
    }

    /** Larger than Spring's own defaults, and a key whose characters must survive the query string. */
    @Test
    void aSignedInSaveUnderTheCapIsStored() {
        String key = "notes/a+b & ü%.txt";
        as(session)
                .multiPart("file", "a.txt", new byte[15 * 1024 * 1024], "text/plain")
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("key", key)
                .when()
                .post(SAVE_PATH)
                .then()
                .statusCode(200);
        assertThat(objectExists(BUCKET, key)).isTrue();
    }

    private int statusBeforeTheBodyIsSent(String method, String path, Map<String, String> headers) throws IOException {
        String extraHeaders = headers.entrySet().stream()
                .map(header -> header.getKey() + ": " + header.getValue() + "\r\n")
                .collect(Collectors.joining());
        String query = "?connectionId=" + connectionId + "&bucket=" + BUCKET + "&key=a.txt";
        String head = method + " /be" + path + query + " HTTP/1.1\r\n"
                + "Host: localhost\r\n"
                + "Content-Type: multipart/form-data; boundary=" + BOUNDARY + "\r\n"
                + "Content-Length: " + ANNOUNCED_BYTES + "\r\n"
                + extraHeaders + "\r\n"
                + "--" + BOUNDARY + "\r\n"
                + "Content-Disposition: form-data; name=\"file\"; filename=\"a.txt\"\r\n\r\n";
        try (Socket socket = new Socket("localhost", appPort)) {
            socket.setSoTimeout(ANSWER_TIMEOUT_MILLIS);
            OutputStream out = socket.getOutputStream();
            out.write(head.getBytes(StandardCharsets.US_ASCII));
            out.write(new byte[SENT_BYTES]);
            out.flush();
            InputStream in = socket.getInputStream();
            String statusLine = new String(in.readNBytes("HTTP/1.1 200".length()), StandardCharsets.US_ASCII);
            return Integer.parseInt(statusLine.substring(statusLine.indexOf(' ') + 1));
        }
    }
}
