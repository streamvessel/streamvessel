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
import java.net.SocketTimeoutException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Predicate;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLHandshakeException;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManagerFactory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * The guard's HTTP and its refusals, against a plain socket on loopback standing in for the TLS
 * transport. Loopback is exactly what production refuses, so these cases pass an address check
 * that admits everything, except the ones that are about the address check.
 */
class GuardedHttpsGetTest {

    private static final URI DOCUMENT = URI.create("https://client.example/oauth/metadata.json");
    private static final int MAX_BODY = 64;

    private ServerSocket server;
    private CompletableFuture<String> request;
    private final List<InetAddress> dialed = new CopyOnWriteArrayList<>();

    @BeforeEach
    void listen() throws IOException {
        server = new ServerSocket(0, 1, InetAddress.getLoopbackAddress());
    }

    @AfterEach
    void close() throws IOException {
        server.close();
    }

    @Test
    void readsABodyOfDeclaredLengthAndSendsAPlainGetForTheHost() throws Exception {
        answer("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 13\r\n\r\n{\"ok\":\"yes\"}\n");

        byte[] body = guard(any()).get(DOCUMENT);

        assertThat(new String(body, StandardCharsets.UTF_8)).isEqualTo("{\"ok\":\"yes\"}\n");
        String sent = request.get(1, TimeUnit.SECONDS);
        assertThat(sent).startsWith("GET /oauth/metadata.json HTTP/1.1\r\n");
        assertThat(sent).contains("\r\nHost: client.example\r\n", "\r\nConnection: close\r\n");
    }

    @Test
    void skipsAnInterimAnswer() throws Exception {
        answer("HTTP/1.1 103 Early Hints\r\nLink: </a>\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}");

        assertThat(new String(guard(any()).get(DOCUMENT), StandardCharsets.UTF_8))
                .isEqualTo("{}");
    }

    @Test
    void readsAChunkedBody() throws Exception {
        answer("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n{\"a\"\r\n3;ext=1\r\n:1}\r\n0\r\n\r\n");

        assertThat(new String(guard(any()).get(DOCUMENT), StandardCharsets.UTF_8))
                .isEqualTo("{\"a\":1}");
    }

    @Test
    void readsABodyThatRunsToTheClose() throws Exception {
        answer("HTTP/1.0 200 OK\r\n\r\n{}");

        assertThat(new String(guard(any()).get(DOCUMENT), StandardCharsets.UTF_8))
                .isEqualTo("{}");
    }

    @ParameterizedTest
    @ValueSource(ints = {301, 302, 303, 307, 308})
    void neverFollowsARedirect(int status) throws Exception {
        answer("HTTP/1.1 " + status + " Moved\r\nLocation: http://169.254.169.254/\r\nContent-Length: 0\r\n\r\n");

        assertThatThrownBy(() -> guard(any()).get(DOCUMENT))
                .isInstanceOf(GuardedHttps.Refused.class)
                .hasMessageContaining("redirect");
        assertThat(dialed).hasSize(1);
    }

    @Test
    void refusesAnythingButOk() throws Exception {
        answer("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");

        assertThatThrownBy(() -> guard(any()).get(DOCUMENT)).hasMessageContaining("404");
    }

    @Test
    void refusesADeclaredLengthOverTheCap() throws Exception {
        answer("HTTP/1.1 200 OK\r\nContent-Length: " + (MAX_BODY + 1) + "\r\n\r\n" + "x".repeat(MAX_BODY + 1));

        assertThatThrownBy(() -> guard(any()).get(DOCUMENT)).hasMessageContaining("larger than");
    }

    @Test
    void refusesChunksThatAddUpOverTheCap() throws Exception {
        String chunk = Integer.toHexString(MAX_BODY / 2 + 1) + "\r\n" + "x".repeat(MAX_BODY / 2 + 1) + "\r\n";
        answer("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n" + chunk + chunk + "0\r\n\r\n");

        assertThatThrownBy(() -> guard(any()).get(DOCUMENT)).hasMessageContaining("larger than");
    }

    @Test
    void refusesAnUndeclaredBodyOverTheCap() throws Exception {
        answer("HTTP/1.1 200 OK\r\n\r\n" + "x".repeat(MAX_BODY + 1));

        assertThatThrownBy(() -> guard(any()).get(DOCUMENT)).hasMessageContaining("larger than");
    }

    @Test
    void refusesHeadersWithoutEnd() throws Exception {
        answer("HTTP/1.1 200 OK\r\nX-Padding: " + "x".repeat(20_000) + "\r\n\r\n{}");

        assertThatThrownBy(() -> guard(any()).get(DOCUMENT)).hasMessageContaining("headers too large");
    }

    @Test
    void refusesACompressedBody() throws Exception {
        answer("HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 2\r\n\r\n{}");

        assertThatThrownBy(() -> guard(any()).get(DOCUMENT)).hasMessageContaining("gzip");
    }

    @Test
    void givesUpOnAServerThatNeverAnswersWithinTheTotal() throws Exception {
        Thread.ofVirtual().start(() -> {
            try (Socket held = server.accept()) {
                held.getInputStream().readAllBytes(); // until the guard hangs up
            } catch (IOException ignored) {
                // The guard hung up, which is the point.
            }
        });
        GuardedHttpsGet impatient = impatient(8, loopback(), transport());

        long started = System.nanoTime();
        assertThatThrownBy(() -> impatient.get(DOCUMENT)).hasMessageContaining("no answer within");
        assertThat(Duration.ofNanos(System.nanoTime() - started)).isLessThan(Duration.ofSeconds(2));
    }

    @ParameterizedTest
    @ValueSource(strings = {"127.0.0.1", "169.254.169.254", "10.1.2.3", "::1", "fd00::1"})
    void neverConnectsToAHostThatResolvesInward(String address) throws Exception {
        GuardedHttpsGet guard =
                guard(host -> new InetAddress[] {InetAddress.getByName(address)}, PublicAddresses::isPublic);

        assertThatThrownBy(() -> guard.get(DOCUMENT)).hasMessageContaining("non-public");
        assertThat(dialed).isEmpty();
    }

    @Test
    void refusesAHostThatAlsoResolvesInward() throws Exception {
        GuardedHttpsGet guard = guard(
                host -> new InetAddress[] {InetAddress.getByName("1.1.1.1"), InetAddress.getByName("127.0.0.1")},
                PublicAddresses::isPublic);

        assertThatThrownBy(() -> guard.get(DOCUMENT)).hasMessageContaining("non-public");
        assertThat(dialed).isEmpty();
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "http://client.example/metadata.json",
                "https://client.example:8443/metadata.json",
                "https://user@client.example/metadata.json",
                "https://127.0.0.1/metadata.json",
                "https://[::1]/metadata.json"
            })
    void refusesAUrlOfTheWrongShapeBeforeResolvingIt(String url) {
        AtomicInteger resolved = new AtomicInteger();
        GuardedHttpsGet guard = guard(
                host -> {
                    resolved.incrementAndGet();
                    return new InetAddress[] {InetAddress.getLoopbackAddress()};
                },
                any());

        assertThatThrownBy(() -> guard.get(URI.create(url))).isInstanceOf(GuardedHttps.Refused.class);
        assertThat(resolved).hasValue(0);
    }

    @Test
    void connectsToTheAddressItCheckedNeverToTheNameAgain() throws Exception {
        answer("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}");
        InetAddress checked = InetAddress.getByName("192.0.2.10");

        guard(host -> new InetAddress[] {checked}, any()).get(DOCUMENT);

        assertThat(dialed).containsExactly(checked);
    }

    @Test
    void aReadTimeoutOfTheSocketIsNoAnswerToo() {
        // The socket's read timeout equals the total, so either can fire first; both must read alike.
        GuardedHttpsGet guard = new GuardedHttpsGet(
                Duration.ofSeconds(5),
                Duration.ofSeconds(10),
                MAX_BODY,
                8,
                loopback(),
                any(),
                (address, host, t) -> new Socket() {
                    @Override
                    public InputStream getInputStream() {
                        return new InputStream() {
                            @Override
                            public int read() throws IOException {
                                throw new SocketTimeoutException("Read timed out");
                            }
                        };
                    }

                    @Override
                    public OutputStream getOutputStream() {
                        return OutputStream.nullOutputStream();
                    }
                });

        assertThatThrownBy(() -> guard.get(DOCUMENT)).hasMessageContaining("no answer within");
    }

    @Test
    void givesUpOnAResolverThatNeverAnswersWithinTheTotal() {
        CountDownLatch never = new CountDownLatch(1);
        GuardedHttpsGet impatient = impatient(
                8,
                host -> {
                    awaitUninterruptibly(never);
                    return new InetAddress[] {InetAddress.getLoopbackAddress()};
                },
                transport());

        long started = System.nanoTime();
        assertThatThrownBy(() -> impatient.get(DOCUMENT)).hasMessageContaining("no answer within");
        assertThat(Duration.ofNanos(System.nanoTime() - started)).isLessThan(Duration.ofSeconds(2));
        never.countDown();
    }

    @Test
    void anExchangeTheCallerGaveUpOnStillHoldsItsPlaceUntilItEnds() throws Exception {
        // A lookup that outlives the total (a nameserver that never answers) must keep counting, or
        // fresh hostnames could pile up stuck lookups without limit.
        CountDownLatch lookupEnds = new CountDownLatch(1);
        GuardedHttpsGet single = impatient(
                1,
                host -> {
                    if (host.equals("stuck.example")) {
                        awaitUninterruptibly(lookupEnds);
                    }
                    return new InetAddress[] {InetAddress.getLoopbackAddress()};
                },
                // Every connection fails at once: this case is about the slot, not the exchange.
                (address, host, timeout) -> {
                    throw new IOException("connection refused");
                });

        assertThatThrownBy(() -> single.get(URI.create("https://stuck.example/metadata.json")))
                .hasMessageContaining("no answer within");
        assertThatThrownBy(() -> single.get(DOCUMENT)).hasMessageContaining("too many requests");

        lookupEnds.countDown();
        // The stuck exchange now ends and returns its slot: a fetch is attempted again, and fails
        // on its own account rather than for want of a slot.
        String outcome = null;
        for (int attempt = 0; attempt < 100 && (outcome == null || outcome.contains("too many requests")); attempt++) {
            try {
                single.get(DOCUMENT);
                outcome = "fetched";
            } catch (GuardedHttps.Refused e) {
                outcome = e.getMessage();
                Thread.sleep(20);
            }
        }
        assertThat(outcome).isEqualTo("could not connect");
    }

    @Test
    void tlsRefusesACertificateForAnotherName(@TempDir Path dir) throws Exception {
        char[] password = "changeit".toCharArray();
        Path keys = dir.resolve("server.p12");
        Process keytool = new ProcessBuilder(
                        Path.of(System.getProperty("java.home"), "bin", "keytool")
                                .toString(),
                        "-genkeypair",
                        "-alias",
                        "server",
                        "-keyalg",
                        "EC",
                        "-groupname",
                        "secp256r1",
                        "-dname",
                        "CN=client.example",
                        "-ext",
                        "SAN=dns:client.example",
                        "-validity",
                        "2",
                        "-storetype",
                        "PKCS12",
                        "-keystore",
                        keys.toString(),
                        "-storepass",
                        "changeit",
                        "-keypass",
                        "changeit")
                .redirectErrorStream(true)
                .start();
        assertThat(keytool.waitFor(60, TimeUnit.SECONDS)).isTrue();
        assertThat(keytool.exitValue())
                .as(new String(keytool.getInputStream().readAllBytes()))
                .isZero();
        KeyStore serverKeys = KeyStore.getInstance("PKCS12");
        try (InputStream in = Files.newInputStream(keys)) {
            serverKeys.load(in, password);
        }
        KeyManagerFactory keyManagers = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        keyManagers.init(serverKeys, password);
        SSLContext serverContext = SSLContext.getInstance("TLS");
        serverContext.init(keyManagers.getKeyManagers(), null, null);
        // The client trusts this certificate, so the only thing left to refuse it is its name.
        KeyStore trusted = KeyStore.getInstance("PKCS12");
        trusted.load(null, null);
        trusted.setCertificateEntry("server", serverKeys.getCertificate("server"));
        TrustManagerFactory trustManagers = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        trustManagers.init(trusted);
        SSLContext clientContext = SSLContext.getInstance("TLS");
        clientContext.init(null, trustManagers.getTrustManagers(), null);

        try (SSLServerSocket tlsServer = (SSLServerSocket)
                serverContext.getServerSocketFactory().createServerSocket(0, 2, InetAddress.getLoopbackAddress())) {
            Thread.ofVirtual().start(() -> {
                for (int i = 0; i < 2; i++) {
                    try (Socket accepted = tlsServer.accept()) {
                        ((SSLSocket) accepted).startHandshake();
                    } catch (IOException ignored) {
                        // The refused handshake fails on this side too.
                    }
                }
            });
            InetSocketAddress address =
                    new InetSocketAddress(InetAddress.getLoopbackAddress(), tlsServer.getLocalPort());

            try (Socket accepted = GuardedHttps.tls(
                    clientContext.getSocketFactory(), address, "client.example", Duration.ofSeconds(5))) {
                assertThat(accepted.isConnected()).isTrue();
            }
            assertThatThrownBy(() -> GuardedHttps.tls(
                            clientContext.getSocketFactory(), address, "other.example", Duration.ofSeconds(5)))
                    .isInstanceOf(SSLHandshakeException.class);
        }
    }

    // ----- helpers -----

    private static Predicate<InetAddress> any() {
        return address -> true;
    }

    private GuardedHttpsGet guard(Predicate<InetAddress> allowed) {
        return guard(loopback(), allowed);
    }

    /** Generous limits: these cases are about what the guard reads, not how long it waits. */
    private GuardedHttpsGet guard(GuardedHttps.Resolver resolver, Predicate<InetAddress> allowed) {
        return new GuardedHttpsGet(
                Duration.ofSeconds(5), Duration.ofSeconds(10), MAX_BODY, 8, resolver, allowed, transport());
    }

    /** Short limits, for the cases about giving up. */
    private static GuardedHttpsGet impatient(
            int maxInFlight, GuardedHttps.Resolver resolver, GuardedHttps.Transport transport) {
        return new GuardedHttpsGet(
                Duration.ofMillis(300), Duration.ofMillis(300), MAX_BODY, maxInFlight, resolver, any(), transport);
    }

    private static GuardedHttps.Resolver loopback() {
        return host -> new InetAddress[] {InetAddress.getLoopbackAddress()};
    }

    private GuardedHttps.Transport transport() {
        return (address, host, t) -> {
            dialed.add(address.getAddress());
            // Always the stub, whatever was dialed: the dialed address is what the cases check.
            return new Socket(InetAddress.getLoopbackAddress(), server.getLocalPort());
        };
    }

    /**
     * One connection, answered with these bytes once the request's headers have arrived. On a thread
     * of its own: a shared pool can be starved on a small CI runner, and then the guard times out
     * waiting for an answer that was never sent.
     */
    private void answer(String response) {
        request = new CompletableFuture<>();
        Thread.ofVirtual().start(() -> {
            try (Socket socket = server.accept()) {
                String sent = readHeaders(socket.getInputStream());
                socket.getOutputStream().write(response.getBytes(StandardCharsets.ISO_8859_1));
                socket.getOutputStream().flush();
                request.complete(sent);
            } catch (IOException e) {
                request.complete("failed: " + e);
            }
        });
    }

    /** As a native DNS lookup waits: an interrupt does not end it. */
    private static void awaitUninterruptibly(CountDownLatch latch) {
        boolean interrupted = false;
        while (true) {
            try {
                latch.await();
                break;
            } catch (InterruptedException e) {
                interrupted = true;
            }
        }
        if (interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    private static String readHeaders(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        while (!out.toString(StandardCharsets.ISO_8859_1).endsWith("\r\n\r\n")) {
            int b = in.read();
            if (b == -1) {
                break;
            }
            out.write(b);
        }
        return out.toString(StandardCharsets.ISO_8859_1);
    }
}
