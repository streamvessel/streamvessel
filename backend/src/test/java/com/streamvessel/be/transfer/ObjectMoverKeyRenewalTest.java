package com.streamvessel.be.transfer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.RoleSessionOpener;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3ClientProvider.ClientTimeouts;
import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.util.MutableClock;
import com.streamvessel.be.util.StsAnswers;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/**
 * A worker transfer that runs longer than its session keys last renews them and finishes. The real
 * S3 and STS clients, built the way the worker builds them, against one local server standing in
 * for both: it issues keys that last a set time on the test's clock and refuses a request signed
 * with expired keys, as S3 does. Each finished part moves the clock.
 *
 * The clock starts far in the future, so code that read the system clock instead would see keys
 * that never expire, never renew them, and be refused. When a renewal runs in the background is
 * pinned in {@code RoleSessionOpenerStsTest}.
 */
class ObjectMoverKeyRenewalTest {

    /** Under S3's real minimum, which only TransferProperties' startup check enforces: only the
     *  number of parts matters here. */
    private static final int PART_BYTES = 1024;

    private static final int PARTS = 5;
    private static final ClientTimeouts WORKER_TIMEOUTS =
            new ClientTimeouts(Duration.ofSeconds(60), Duration.ofSeconds(30));
    private static final Pattern CREDENTIAL = Pattern.compile("Credential=([^/]+)/");
    private static final Pattern RANGE = Pattern.compile("bytes=(\\d+)-(\\d+)");
    private static final Pattern PART_NUMBER = Pattern.compile("partNumber=(\\d+)");

    private final MutableClock clock = new MutableClock(Instant.parse("2100-01-01T00:00:00Z"));
    private volatile Duration keyLifetime;
    private Duration perPart;
    private final Map<String, Instant> keyExpiry = new ConcurrentHashMap<>();
    private final Map<String, String> keyToken = new ConcurrentHashMap<>();
    private final AtomicInteger keysIssued = new AtomicInteger();
    private final AtomicInteger refused = new AtomicInteger();
    private final List<SignedPart> signedParts = new CopyOnWriteArrayList<>();
    private HttpServer server;
    private String endpoint;

    private record SignedPart(int partNumber, String accessKey, Instant at) {}

    @BeforeEach
    void startServer() throws IOException {
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/", exchange -> {
            try (exchange) {
                answer(exchange);
            }
        });
        server.start();
        endpoint = "http://127.0.0.1:" + server.getAddress().getPort();
    }

    @AfterEach
    void stopServer() {
        server.stop(0);
    }

    /**
     * Ten-minute keys sit inside the 30-minute renewal window from the start, so every renewal is
     * one a request waits for; an hour, as AWS issues, is first renewed in the background.
     */
    @ParameterizedTest(name = "{0}-minute keys, {1} minutes a part")
    @CsvSource({"10, 4", "60, 20"})
    void aTransferThatOutlivesItsKeysRenewsThemAndFinishes(int keyMinutes, int partMinutes) {
        keyLifetime = Duration.ofMinutes(keyMinutes);
        perPart = Duration.ofMinutes(partMinutes);
        ConnectionSecrets secrets = mock(ConnectionSecrets.class);
        when(secrets.secretKeyOf(any())).thenReturn("stored-secret");
        StorageEndpointPolicy policy = new StorageEndpointPolicy(true);
        S3ClientProvider provider =
                new S3ClientProvider(secrets, policy, null, new RoleSessionOpener(policy, clock), null, clock);
        StorageGateway source = provider.getStorageGateway(roleConnection(), "src", WORKER_TIMEOUTS);
        StorageGateway destination = provider.getStorageGateway(roleConnection(), "dst", WORKER_TIMEOUTS);
        assertThat(destination.effectivePresignMinutes(180))
                .as("a link is capped by the keys' life on the same clock")
                .isEqualTo(keyMinutes);

        TransferProperties properties = new TransferProperties();
        properties.setPartSizeBytes(PART_BYTES);
        long size = (long) PART_BYTES * PARTS;
        ObjectMeta sourceMeta = new ObjectMeta(Map.of("Content-Length", size, "ETag", "\"source\""), Map.of(), null);

        new ObjectMover(properties)
                .copy(
                        source,
                        destination,
                        false,
                        new ObjectCopy("src", "big.bin", size, "dst", "big.bin"),
                        null,
                        new ClockPerPart(),
                        sourceMeta);

        assertThat(refused.get()).as("no request was signed with expired keys").isZero();
        assertThat(signedParts).hasSize(PARTS);
        SignedPart first = signedParts.getFirst();
        SignedPart last = signedParts.getLast();
        assertThat(keyExpiry.get(first.accessKey()))
                .as("the transfer outlived the keys its first part was signed with")
                .isBefore(last.at());
        assertThat(signedParts.stream().map(SignedPart::accessKey).distinct().count())
                .as("later parts were signed with renewed keys")
                .isGreaterThan(1);
    }

    private S3ConnectionEntity roleConnection() {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(UUID.randomUUID());
        connection.setAccessKey("AKIASTORED");
        connection.setServiceEndpoint(endpoint);
        connection.setAssumeRole(true);
        return connection;
    }

    /** Each finished part costs the transfer {@link #perPart} on the clock. */
    private final class ClockPerPart implements ObjectMover.MultipartCheckpoint {
        @Override
        public void uploadStarted(
                String uploadId,
                long partSize,
                String expectedETag,
                ObjectAttributes attributes,
                List<String> abandonedUploadIds) {}

        @Override
        public void resumed(List<MultipartPart> confirmedParts) {}

        @Override
        public void partCompleted(MultipartPart part) {
            clock.advance(perPart);
        }

        @Override
        public void blockingCallFinished() {}

        @Override
        public void abandonedWithoutReplacement(String uploadId) {}

        @Override
        public boolean abandonOn(RuntimeException failure) {
            return false;
        }
    }

    private void answer(HttpExchange exchange) throws IOException {
        byte[] body = exchange.getRequestBody().readAllBytes();
        String path = exchange.getRequestURI().getPath();
        String query = exchange.getRequestURI().getRawQuery();
        String method = exchange.getRequestMethod();
        if (method.equals("POST") && path.equals("/")) {
            assumeRole(exchange, new String(body, StandardCharsets.UTF_8));
            return;
        }
        String accessKey = accessKeyOf(exchange);
        Instant expiry = accessKey == null ? null : keyExpiry.get(accessKey);
        String token = exchange.getRequestHeaders().getFirst("X-Amz-Security-Token");
        if (expiry == null
                || !expiry.isAfter(clock.instant())
                || !keyToken.get(accessKey).equals(token)) {
            refused.incrementAndGet();
            send(exchange, 400, Map.of(), s3Error("ExpiredToken", "The provided token has expired."));
            return;
        }
        if (method.equals("POST") && "uploads".equals(stripEquals(query))) {
            send(exchange, 200, Map.of(), """
                    <InitiateMultipartUploadResult><Bucket>dst</Bucket><Key>big.bin</Key>\
                    <UploadId>upload-1</UploadId></InitiateMultipartUploadResult>""".getBytes(StandardCharsets.UTF_8));
        } else if (method.equals("GET")) {
            Matcher range = RANGE.matcher(exchange.getRequestHeaders().getFirst("Range"));
            assertThat(range.matches()).isTrue();
            long first = Long.parseLong(range.group(1));
            long last = Long.parseLong(range.group(2));
            send(
                    exchange,
                    206,
                    Map.of("ETag", "\"source\"", "Content-Range", "bytes %d-%d/*".formatted(first, last)),
                    new byte[(int) (last - first + 1)]);
        } else if (method.equals("PUT")) {
            Matcher part = PART_NUMBER.matcher(query);
            assertThat(part.find()).isTrue();
            int partNumber = Integer.parseInt(part.group(1));
            signedParts.add(new SignedPart(partNumber, accessKey, clock.instant()));
            send(exchange, 200, Map.of("ETag", "\"part-" + partNumber + "\""), new byte[0]);
        } else if (method.equals("POST")) {
            send(exchange, 200, Map.of(), """
                    <CompleteMultipartUploadResult><Bucket>dst</Bucket><Key>big.bin</Key>\
                    <ETag>"done"</ETag></CompleteMultipartUploadResult>""".getBytes(StandardCharsets.UTF_8));
        } else {
            send(exchange, 501, Map.of(), s3Error("NotImplemented", method + " " + path));
        }
    }

    /** STS at the storage's own address, as off AWS: a fresh key, valid {@link #keyLifetime} on the clock. */
    private void assumeRole(HttpExchange exchange, String form) throws IOException {
        assertThat(form).contains("Action=AssumeRole");
        String accessKey = "ASIA" + keysIssued.incrementAndGet();
        String token = "token-" + accessKey;
        Instant expiry = clock.instant().plus(keyLifetime).truncatedTo(ChronoUnit.SECONDS);
        keyToken.put(accessKey, token);
        keyExpiry.put(accessKey, expiry);
        send(
                exchange,
                200,
                Map.of(),
                StsAnswers.assumeRole(accessKey, "session-secret", token, expiry)
                        .getBytes(StandardCharsets.UTF_8));
    }

    private static String accessKeyOf(HttpExchange exchange) {
        String authorization = exchange.getRequestHeaders().getFirst("Authorization");
        if (authorization == null) {
            return null;
        }
        Matcher credential = CREDENTIAL.matcher(authorization);
        return credential.find() ? credential.group(1) : null;
    }

    private static String stripEquals(String query) {
        return query == null ? null : query.endsWith("=") ? query.substring(0, query.length() - 1) : query;
    }

    private static byte[] s3Error(String code, String message) {
        return "<Error><Code>%s</Code><Message>%s</Message></Error>"
                .formatted(code, message)
                .getBytes(StandardCharsets.UTF_8);
    }

    private static void send(HttpExchange exchange, int status, Map<String, String> headers, byte[] body)
            throws IOException {
        headers.forEach((name, value) -> exchange.getResponseHeaders().add(name, value));
        exchange.getResponseHeaders().add("Content-Type", "application/xml");
        exchange.sendResponseHeaders(status, body.length == 0 ? -1 : body.length);
        exchange.getResponseBody().write(body);
    }
}
