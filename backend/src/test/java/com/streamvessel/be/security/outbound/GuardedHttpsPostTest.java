package com.streamvessel.be.security.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Predicate;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * The POST guard's HTTP and its refusals, against a plain socket on loopback standing in for the TLS
 * transport, as in {@link GuardedHttpsGetTest}. Loopback is exactly what production refuses, so
 * these cases pass an address check that admits everything, except the ones about the check.
 */
class GuardedHttpsPostTest {

    private static final URI RECEIVER = URI.create("https://hooks.example/webhook/abc?x=1");
    private static final byte[] BODY = "{\"type\":\"object.created\"}".getBytes(StandardCharsets.UTF_8);
    private static final int MAX_ANSWER = 64;

    private ServerSocket server;
    private CompletableFuture<String> request;
    private final List<InetSocketAddress> dialed = new CopyOnWriteArrayList<>();

    @BeforeEach
    void listen() throws IOException {
        server = new ServerSocket(0, 1, InetAddress.getLoopbackAddress());
    }

    @AfterEach
    void close() throws IOException {
        server.close();
    }

    @Test
    void postsTheBodyWithTheCallersHeadersAndFramesItItself() throws Exception {
        answer("HTTP/1.1 202 Accepted\r\nContent-Length: 2\r\n\r\nok");
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("Content-Type", "application/json");
        headers.put("webhook-id", "evt_1");
        headers.put("webhook-signature", "v1,abc= v1,def=");

        GuardedHttpsPost.Answer answer = guard(any()).post(RECEIVER, headers, BODY);

        assertThat(answer.status()).isEqualTo(202);
        assertThat(new String(answer.body(), StandardCharsets.UTF_8)).isEqualTo("ok");
        String sent = request.get(1, TimeUnit.SECONDS);
        assertThat(sent).startsWith("POST /webhook/abc?x=1 HTTP/1.1\r\nHost: hooks.example\r\n");
        assertThat(sent)
                .contains(
                        "\r\nContent-Type: application/json\r\n",
                        "\r\nwebhook-id: evt_1\r\n",
                        "\r\nwebhook-signature: v1,abc= v1,def=\r\n",
                        "\r\nContent-Length: " + BODY.length + "\r\n",
                        "\r\nConnection: close\r\n")
                .endsWith("\r\n\r\n" + new String(BODY, StandardCharsets.UTF_8));
    }

    @ParameterizedTest
    @ValueSource(ints = {400, 404, 410, 500, 503})
    void anyStatusIsAnAnswer(int status) throws Exception {
        answer("HTTP/1.1 " + status + " Whatever\r\nContent-Length: 4\r\n\r\nnope");

        GuardedHttpsPost.Answer answer = guard(any()).post(RECEIVER, Map.of(), BODY);

        assertThat(answer.status()).isEqualTo(status);
        assertThat(new String(answer.body(), StandardCharsets.UTF_8)).isEqualTo("nope");
    }

    @ParameterizedTest
    @ValueSource(ints = {301, 302, 303, 307, 308})
    void aRedirectIsAnAnswerAndNeverFollowed(int status) throws Exception {
        answer("HTTP/1.1 " + status + " Moved\r\nLocation: https://169.254.169.254/\r\nContent-Length: 0\r\n\r\n");

        GuardedHttpsPost.Answer answer = guard(any()).post(RECEIVER, Map.of(), BODY);

        assertThat(answer.status()).isEqualTo(status);
        assertThat(dialed).hasSize(1);
    }

    @Test
    void keepsOnlyTheStartOfALongDeclaredBody() throws Exception {
        answer("HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\n" + "x".repeat(1000));

        assertThat(guard(any()).post(RECEIVER, Map.of(), BODY).body()).hasSize(MAX_ANSWER);
    }

    @Test
    void keepsOnlyTheStartOfALongUndeclaredBody() throws Exception {
        answer("HTTP/1.1 200 OK\r\n\r\n" + "x".repeat(1000));

        assertThat(guard(any()).post(RECEIVER, Map.of(), BODY).body()).hasSize(MAX_ANSWER);
    }

    @Test
    void decodesAChunkedBodyUpToTheCap() throws Exception {
        String chunk = Integer.toHexString(40) + "\r\n" + "y".repeat(40) + "\r\n";
        answer("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n{\"a\"\r\n" + chunk + chunk + "0\r\n\r\n");

        byte[] body = guard(any()).post(RECEIVER, Map.of(), BODY).body();

        assertThat(new String(body, StandardCharsets.UTF_8)).isEqualTo("{\"a\"" + "y".repeat(MAX_ANSWER - 4));
    }

    @Test
    void aBodyThatIsCompressedOrCutShortStillGivesTheStatus() throws Exception {
        answer("HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 2\r\n\r\n\u001f\u008b");
        assertThat(guard(any()).post(RECEIVER, Map.of(), BODY))
                .satisfies(a -> assertThat(a.status()).isEqualTo(200))
                .satisfies(a -> assertThat(a.body()).isEmpty());

        answer("HTTP/1.1 204 No Content\r\nContent-Length: 50\r\n\r\nshort");
        assertThat(guard(any()).post(RECEIVER, Map.of(), BODY))
                .satisfies(a -> assertThat(a.status()).isEqualTo(204))
                .satisfies(a ->
                        assertThat(new String(a.body(), StandardCharsets.UTF_8)).isEqualTo("short"));
    }

    @Test
    void skipsInterimAnswersForTheFinalOne() throws Exception {
        answer("HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 103 Early Hints\r\nLink: </a>\r\n\r\n"
                + "HTTP/1.1 201 Created\r\nContent-Length: 2\r\n\r\nok");

        GuardedHttpsPost.Answer answer = guard(any()).post(RECEIVER, Map.of(), BODY);

        assertThat(answer.status()).isEqualTo(201);
        assertThat(new String(answer.body(), StandardCharsets.UTF_8)).isEqualTo("ok");
    }

    @Test
    void aBodyThatStallsKeepsTheStatusAndWhatCameOfIt() throws Exception {
        CountDownLatch hangUp = new CountDownLatch(1);
        Thread.ofVirtual().start(() -> {
            try (Socket socket = server.accept()) {
                readRequest(socket.getInputStream());
                // No length, and the connection held open: the body never ends.
                socket.getOutputStream().write("HTTP/1.1 200 OK\r\n\r\npartial".getBytes(StandardCharsets.US_ASCII));
                socket.getOutputStream().flush();
                hangUp.await(30, TimeUnit.SECONDS);
            } catch (IOException | InterruptedException ignored) {
                // The test is over.
            }
        });

        try {
            GuardedHttpsPost.Answer answer = guard(any()).post(RECEIVER, Map.of(), BODY);

            assertThat(answer.status()).isEqualTo(200);
            assertThat(new String(answer.body(), StandardCharsets.UTF_8)).isEqualTo("partial");
        } finally {
            hangUp.countDown();
        }
    }

    @ParameterizedTest
    @ValueSource(ints = {0, 100})
    void aBodyStalledOrTricklingPastTheTotalStillGivesTheStatus(int trickleMillis) throws Exception {
        // A total shorter than the body's own wait: the total is what must hold.
        CountDownLatch hangUp = new CountDownLatch(1);
        Thread.ofVirtual().start(() -> {
            try (Socket socket = server.accept()) {
                readRequest(socket.getInputStream());
                OutputStream out = socket.getOutputStream();
                out.write("HTTP/1.1 200 OK\r\n\r\nx".getBytes(StandardCharsets.US_ASCII));
                out.flush();
                while (trickleMillis > 0 && !hangUp.await(trickleMillis, TimeUnit.MILLISECONDS)) {
                    out.write('x');
                    out.flush();
                }
                hangUp.await(30, TimeUnit.SECONDS);
            } catch (IOException | InterruptedException ignored) {
                // The guard hung up, which is the point.
            }
        });
        GuardedHttpsPost impatient = new GuardedHttpsPost(
                Duration.ofMillis(800), Duration.ofMillis(800), 1_000_000, 8, true, loopback(), any(), transport());

        try {
            long started = System.nanoTime();
            GuardedHttpsPost.Answer answer = impatient.post(RECEIVER, Map.of(), BODY);

            assertThat(answer.status()).isEqualTo(200);
            assertThat(answer.body()).isNotEmpty();
            assertThat(Duration.ofNanos(System.nanoTime() - started)).isLessThan(Duration.ofMillis(800));
        } finally {
            hangUp.countDown();
        }
    }

    @Test
    void anAnswerSentBeforeTheBodyWasTakenIsStillRead() throws Exception {
        Thread.ofVirtual().start(() -> {
            try (Socket socket = server.accept()) {
                InputStream in = socket.getInputStream();
                while (!new String(in.readNBytes(1), StandardCharsets.ISO_8859_1).equals("\n")) {
                    // Only the request line.
                }
                socket.getOutputStream()
                        .write("HTTP/1.1 413 Too Large\r\nContent-Length: 0\r\n\r\n"
                                .getBytes(StandardCharsets.US_ASCII));
                socket.getOutputStream().flush();
                socket.shutdownOutput();
                // Close without reading the rest, as a receiver refusing the body does.
            } catch (IOException ignored) {
                // The guard's write may fail; that is the case.
            }
        });

        // Large enough that the write cannot finish into the socket buffers before the close.
        GuardedHttpsPost.Answer answer = guard(any()).post(RECEIVER, Map.of(), new byte[8 * 1024 * 1024]);

        assertThat(answer.status()).isEqualTo(413);
    }

    @Test
    void refusesAnAnswerThatIsNotHttp() {
        answer("SSH-2.0-OpenSSH_9.6\r\n");

        assertThatThrownBy(() -> guard(any()).post(RECEIVER, Map.of(), BODY))
                .isInstanceOf(GuardedHttps.Refused.class)
                .hasMessageContaining("not an HTTP/1.1 answer");
    }

    @Test
    void givesUpOnAReceiverThatNeverAnswersWithinTheTotal() {
        Thread.ofVirtual().start(() -> {
            try (Socket held = server.accept()) {
                held.getInputStream().readAllBytes(); // until the guard hangs up
            } catch (IOException ignored) {
                // The guard hung up, which is the point.
            }
        });
        GuardedHttpsPost impatient = new GuardedHttpsPost(
                Duration.ofMillis(300), Duration.ofMillis(300), MAX_ANSWER, 8, true, loopback(), any(), transport());

        long started = System.nanoTime();
        assertThatThrownBy(() -> impatient.post(RECEIVER, Map.of(), BODY)).hasMessageContaining("no answer within");
        assertThat(Duration.ofNanos(System.nanoTime() - started)).isLessThan(Duration.ofSeconds(2));
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "Host",
                "content-length",
                "Transfer-Encoding",
                "Connection",
                "Keep-Alive",
                "TE",
                "Trailer",
                "Upgrade",
                "Expect",
                "Proxy-Authorization",
                "proxy-connection"
            })
    void refusesAHeaderThatWouldSteerTheRequest(String name) {
        assertRefusedBeforeResolving(Map.of(name, "x"), "the guard's to set");
    }

    @ParameterizedTest
    @ValueSource(strings = {"x\r\nHost: internal", "x\nX-Other: 1", "x\u0000", "café"})
    void refusesAHeaderValueThatCouldSmuggleAnother(String value) {
        assertRefusedBeforeResolving(Map.of("X-Token", value), "malformed value");
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "X Token", "X-Token:", "X-Token\r\nHost"})
    void refusesAMalformedHeaderName(String name) {
        assertRefusedBeforeResolving(Map.of(name, "x"), "malformed header name");
    }

    @Test
    void refusesTheSameHeaderTwiceInDifferentCase() {
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("X-Token", "a");
        headers.put("x-token", "b");

        assertRefusedBeforeResolving(headers, "given twice");
    }

    @ParameterizedTest
    @ValueSource(strings = {"127.0.0.1", "169.254.169.254", "10.1.2.3", "192.168.1.5", "::1", "fd00::1"})
    void neverConnectsToAHostThatResolvesInward(String address) {
        GuardedHttpsPost guard =
                guard(host -> new InetAddress[] {InetAddress.getByName(address)}, PublicAddresses::isPublic);

        assertThatThrownBy(() -> guard.post(RECEIVER, Map.of(), BODY)).hasMessageContaining("non-public");
        assertThat(dialed).isEmpty();
    }

    @Test
    void refusesAHostThatAlsoResolvesInward() {
        GuardedHttpsPost guard = guard(
                host -> new InetAddress[] {InetAddress.getByName("1.1.1.1"), InetAddress.getByName("10.0.0.1")},
                PublicAddresses::isPublic);

        assertThatThrownBy(() -> guard.post(RECEIVER, Map.of(), BODY)).hasMessageContaining("non-public");
        assertThat(dialed).isEmpty();
    }

    @Test
    void connectsToTheAddressItCheckedNeverToTheNameAgain() throws Exception {
        answer("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
        InetAddress checked = InetAddress.getByName("192.0.2.10");

        guard(host -> new InetAddress[] {checked}, any()).post(RECEIVER, Map.of(), BODY);

        assertThat(dialed).containsExactly(new InetSocketAddress(checked, 443));
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "http://hooks.example/webhook",
                "https://user:pass@hooks.example/webhook",
                "https:///webhook",
            })
    void refusesAUrlOfTheWrongShapeBeforeResolvingIt(String url) {
        assertRefusedBeforeResolving(URI.create(url), Map.of(), "");
    }

    @Test
    void takesTheSchemeInAnyCaseAsTheAutomationApiSavesIt() throws Exception {
        answer("HTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n");

        assertThat(guard(any())
                        .post(URI.create("HTTPS://hooks.example/webhook"), Map.of(), BODY)
                        .status())
                .isEqualTo(204);
    }

    @Test
    void sendsANonAsciiPathAndQueryPercentEncoded() throws Exception {
        answer("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");

        guard(any()).post(URI.create("https://hooks.example/p\u00e4th/\u00fc?q=\u00e9"), Map.of(), BODY);

        assertThat(request.get(1, TimeUnit.SECONDS)).startsWith("POST /p%C3%A4th/%C3%BC?q=%C3%A9 HTTP/1.1\r\n");
    }

    @Test
    void aHostWithItsRootDotIsTheSameHost() throws Exception {
        answer("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
        List<String> resolved = new CopyOnWriteArrayList<>();

        guard(
                        host -> {
                            resolved.add(host);
                            return new InetAddress[] {InetAddress.getLoopbackAddress()};
                        },
                        any())
                .post(URI.create("https://hooks.example./webhook"), Map.of(), BODY);

        assertThat(resolved).containsExactly("hooks.example");
        assertThat(request.get(1, TimeUnit.SECONDS)).contains("\r\nHost: hooks.example\r\n");
        // And SNI can carry it, where the dotted form throws.
        assertThat(GuardedHttps.tlsParameters(new javax.net.ssl.SSLParameters(), resolved.get(0))
                        .getServerNames())
                .hasSize(1);
    }

    @Test
    void sendsToAnyPortAsTheAutomationApiAccepts() throws Exception {
        answer("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");

        guard(loopback(), any()).post(URI.create("https://n8n.example:5678/webhook/x"), Map.of(), BODY);

        assertThat(dialed).containsExactly(new InetSocketAddress(InetAddress.getLoopbackAddress(), 5678));
        assertThat(request.get(1, TimeUnit.SECONDS)).contains("\r\nHost: n8n.example:5678\r\n");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "https://203.0.113.7/webhook|203.0.113.7",
                "https://[2001:db8::1]:8443/webhook|[2001:db8::1]:8443"
            })
    void sendsToAnAddressCheckedLikeAnyOther(String urlAndHost) throws Exception {
        String[] parts = urlAndHost.split("\\|");
        answer("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
        List<String> resolved = new CopyOnWriteArrayList<>();

        guard(
                        host -> {
                            resolved.add(host);
                            return new InetAddress[] {InetAddress.getByName(host)};
                        },
                        any())
                .post(URI.create(parts[0]), Map.of(), BODY);

        assertThat(resolved).singleElement().satisfies(host -> assertThat(host).doesNotContain("["));
        assertThat(request.get(1, TimeUnit.SECONDS)).contains("\r\nHost: " + parts[1] + "\r\n");
    }

    @Test
    void anAddressOutsideThePublicInternetIsRefusedLikeAName() {
        GuardedHttpsPost guard =
                guard(host -> new InetAddress[] {InetAddress.getByName(host)}, PublicAddresses::isPublic);

        assertThatThrownBy(() -> guard.post(URI.create("https://169.254.169.254/latest"), Map.of(), BODY))
                .hasMessageContaining("non-public");
        assertThat(dialed).isEmpty();
    }

    @Test
    void tlsToAnAddressSendsNoServerNameButStillVerifiesTheCertificate() {
        var parameters = GuardedHttps.tlsParameters(new javax.net.ssl.SSLParameters(), "203.0.113.7");

        assertThat(parameters.getServerNames()).isEmpty();
        assertThat(parameters.getEndpointIdentificationAlgorithm()).isEqualTo("HTTPS");
    }

    @Test
    void theProductionGuardRefusesLoopbackUnlessPrivateTargetsAreAllowed() {
        URI local = URI.create("https://localhost/webhook");

        assertThatThrownBy(() -> new GuardedHttpsPost(Duration.ofSeconds(5), 1, false).post(local, Map.of(), BODY))
                .hasMessageContaining("non-public");
        // Allowed through the address check, then nothing on 443 here takes the TLS connection.
        assertThatThrownBy(() -> new GuardedHttpsPost(Duration.ofSeconds(5), 1, true).post(local, Map.of(), BODY))
                .isInstanceOf(GuardedHttps.Refused.class)
                .message()
                .doesNotContain("non-public");
    }

    // ----- helpers -----

    private void assertRefusedBeforeResolving(Map<String, String> headers, String reason) {
        assertRefusedBeforeResolving(RECEIVER, headers, reason);
    }

    private void assertRefusedBeforeResolving(URI uri, Map<String, String> headers, String reason) {
        AtomicInteger resolved = new AtomicInteger();
        GuardedHttpsPost guard = guard(
                host -> {
                    resolved.incrementAndGet();
                    return new InetAddress[] {InetAddress.getLoopbackAddress()};
                },
                any());

        assertThatThrownBy(() -> guard.post(uri, headers, BODY))
                .isInstanceOf(GuardedHttps.Refused.class)
                .hasMessageContaining(reason);
        assertThat(resolved).hasValue(0);
    }

    private static Predicate<InetAddress> any() {
        return address -> true;
    }

    private GuardedHttpsPost guard(Predicate<InetAddress> allowed) {
        return guard(loopback(), allowed);
    }

    /** Generous limits: these cases are about what the guard sends and reads, not how long it waits. */
    private GuardedHttpsPost guard(GuardedHttps.Resolver resolver, Predicate<InetAddress> allowed) {
        return new GuardedHttpsPost(
                Duration.ofSeconds(5), Duration.ofSeconds(10), MAX_ANSWER, 8, true, resolver, allowed, transport());
    }

    private static GuardedHttps.Resolver loopback() {
        return host -> new InetAddress[] {InetAddress.getLoopbackAddress()};
    }

    private GuardedHttps.Transport transport() {
        return (address, host, t) -> {
            dialed.add(address);
            // Always the stub, whatever was dialed: the dialed address is what the cases check.
            return new Socket(InetAddress.getLoopbackAddress(), server.getLocalPort());
        };
    }

    /**
     * One connection, answered with these bytes once the request's headers and declared body have
     * arrived. On a thread of its own, as in {@link GuardedHttpsGetTest}.
     */
    private void answer(String response) {
        request = new CompletableFuture<>();
        CompletableFuture<String> received = request;
        Thread.ofVirtual().start(() -> {
            try (Socket socket = server.accept()) {
                String sent = readRequest(socket.getInputStream());
                socket.getOutputStream().write(response.getBytes(StandardCharsets.ISO_8859_1));
                socket.getOutputStream().flush();
                received.complete(sent);
            } catch (IOException e) {
                received.complete("failed: " + e);
            }
        });
    }

    private static String readRequest(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        while (!out.toString(StandardCharsets.ISO_8859_1).endsWith("\r\n\r\n")) {
            int b = in.read();
            if (b == -1) {
                return out.toString(StandardCharsets.ISO_8859_1);
            }
            out.write(b);
        }
        String head = out.toString(StandardCharsets.ISO_8859_1);
        int length = 0;
        for (String line : head.split("\r\n")) {
            if (line.toLowerCase().startsWith("content-length:")) {
                length = Integer.parseInt(
                        line.substring("content-length:".length()).strip());
            }
        }
        return head + new String(in.readNBytes(length), StandardCharsets.ISO_8859_1);
    }
}
