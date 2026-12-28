package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.S3ClientProvider.ClientTimeouts;
import com.streamvessel.be.service.S3ClientProvider.ConnectionCredentials;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.util.StsAnswers;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.locks.LockSupport;
import java.util.function.BooleanSupplier;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.AwsSessionCredentials;
import software.amazon.awssdk.regions.Region;

/** The real STS client, against a local server standing in for STS. */
class RoleSessionOpenerStsTest {

    private static final String ROLE = "arn:aws:iam::123456789012:role/SV";
    private static final AwsBasicCredentials KEY_PAIR = AwsBasicCredentials.create("AKIAKEY", "secret");

    private final AtomicReference<String> requestBody = new AtomicReference<>();
    private final AtomicReference<Duration> sessionLifetime = new AtomicReference<>(Duration.ofHours(1));
    private final AtomicBoolean refusing = new AtomicBoolean();
    private final AtomicInteger requests = new AtomicInteger();
    private final AtomicReference<String> accessKeyId = new AtomicReference<>("ASIATEMP");
    private final AtomicReference<CountDownLatch> answerHeld = new AtomicReference<>(new CountDownLatch(0));
    private HttpServer sts;
    private String endpoint;

    @BeforeEach
    void startSts() throws IOException {
        sts = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        sts.createContext("/", exchange -> {
            requestBody.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            requests.incrementAndGet();
            awaitUninterrupted(answerHeld.get());
            boolean refuse = refusing.get();
            byte[] answer = (refuse ? REFUSAL : assumeRoleResponse(accessKeyId.get(), sessionLifetime.get()))
                    .getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "text/xml");
            exchange.sendResponseHeaders(refuse ? 403 : 200, answer.length);
            exchange.getResponseBody().write(answer);
            exchange.close();
        });
        sts.start();
        endpoint = "http://127.0.0.1:" + sts.getAddress().getPort();
    }

    @AfterEach
    void stopSts() {
        sts.stop(0);
    }

    private static final String REFUSAL = """
            <ErrorResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/">
              <Error><Type>Sender</Type><Code>AccessDenied</Code><Message>not authorized</Message></Error>
              <RequestId>r1</RequestId>
            </ErrorResponse>
            """;

    private static String assumeRoleResponse(String accessKeyId, Duration lifetime) {
        return StsAnswers.assumeRole(
                accessKeyId, "temp-secret", "temp-token", Instant.now().plus(lifetime));
    }

    private ConnectionCredentials open(StorageEndpointPolicy policy, AssumeRole role, String storageEndpoint) {
        return new RoleSessionOpener(policy)
                .open(KEY_PAIR, role, Region.US_EAST_1, ClientTimeouts.API, storageEndpoint);
    }

    private String sent(String parameter) {
        for (String pair : requestBody.get().split("&")) {
            String[] parts = pair.split("=", 2);
            if (parts[0].equals(parameter)) {
                return URLDecoder.decode(parts[1], StandardCharsets.UTF_8);
            }
        }
        return null;
    }

    @Test
    void aNamedStsEndpointIsAskedForTheRoleAndItsSessionSigns() {
        try (ConnectionCredentials session = open(
                new StorageEndpointPolicy(true), new AssumeRole(ROLE, "ext-id", endpoint, "streamvessel-c1"), null)) {
            AwsSessionCredentials credentials =
                    (AwsSessionCredentials) session.provider().resolveCredentials();

            assertThat(credentials.accessKeyId()).isEqualTo("ASIATEMP");
            assertThat(credentials.sessionToken()).isEqualTo("temp-token");
        }
        assertThat(sent("Action")).isEqualTo("AssumeRole");
        assertThat(sent("RoleArn")).isEqualTo(ROLE);
        assertThat(sent("ExternalId")).isEqualTo("ext-id");
        assertThat(sent("RoleSessionName")).isEqualTo("streamvessel-c1");
        assertThat(sent("DurationSeconds")).isEqualTo("3600");
    }

    /** MinIO serves STS at its S3 endpoint and takes no role ARN. */
    @Test
    void withNoStsEndpointACustomStorageEndpointIsAskedAndNoArnIsSent() {
        try (ConnectionCredentials session =
                open(new StorageEndpointPolicy(true), new AssumeRole(null, null, null, "streamvessel-c1"), endpoint)) {
            assertThat(session.provider().resolveCredentials().accessKeyId()).isEqualTo("ASIATEMP");
        }
        assertThat(sent("Action")).isEqualTo("AssumeRole");
        assertThat(sent("RoleArn")).isNull();
    }

    /** The STS client connects under the same policy as every S3 client. */
    @Test
    void aStsHostThePolicyRefusesIsNeverReachedAndNamesTheStsEndpoint() {
        try (ConnectionCredentials session =
                open(new StorageEndpointPolicy(false), new AssumeRole(ROLE, null, endpoint, "sv"), null)) {
            assertThatThrownBy(() -> session.provider().resolveCredentials())
                    .isInstanceOfSatisfying(StorageException.class, e -> {
                        assertThat(e.isUnknownHost()).isTrue();
                        assertThat(e.getFailedService()).isEqualTo(StorageException.FailedService.STS);
                        assertThat(RoleSessionOpener.fieldOf(e)).isEqualTo("stsEndpoint");
                    });
        }
        assertThat(requestBody.get()).isNull();
    }

    /** Off AWS with no STS endpoint named, STS is the storage endpoint, so not reaching it is the storage's failure. */
    @Test
    void anUnansweredStorageEndpointAskedForStsIsTheStoragesFailure() throws IOException {
        String closed;
        try (ServerSocket socket = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            closed = "http://127.0.0.1:" + socket.getLocalPort();
        }
        try (ConnectionCredentials session =
                open(new StorageEndpointPolicy(true), new AssumeRole(null, null, null, "sv"), closed)) {
            assertThatThrownBy(() -> session.provider().resolveCredentials())
                    .isInstanceOfSatisfying(StorageException.class, e -> {
                        assertThat(e.getKind()).isEqualTo(StorageException.Kind.CLIENT);
                        assertThat(e.getFailedService()).isEqualTo(StorageException.FailedService.STORAGE);
                    });
        }
    }

    @ParameterizedTest
    @CsvSource({
        "https://sts.eu-west-1.amazonaws.com, us-east-1, eu-west-1",
        "sts.amazonaws.com, eu-west-1, us-east-1",
        "https://sts-fips.us-east-2.amazonaws.com, eu-west-1, us-east-2",
        "https://sts.cn-north-1.amazonaws.com.cn, us-east-1, cn-north-1",
        "https://minio.example.com:9000, eu-cz-1, eu-cz-1",
        "https://sts.zz-made-up-9.amazonaws.com, eu-west-1, eu-west-1",
    })
    void aNamedStsEndpointSignsForTheRegionItNames(String stsEndpoint, String connectionRegion, String signed) {
        assertThat(RoleSessionOpener.stsRegion(stsEndpoint, Region.of(connectionRegion)))
                .isEqualTo(Region.of(signed));
    }

    @Test
    void awsOwnStsIsAskedInUsEast1WhenNoneIsNamed() {
        assertThat(RoleSessionOpener.stsRegion(null, Region.EU_WEST_1)).isEqualTo(Region.US_EAST_1);
    }

    /**
     * A renewal that fails while the session is still good keeps serving that session, and STS is
     * not asked again until a pause has passed.
     */
    @Test
    void aFailedRenewalKeepsServingTheSessionWhileItLasts() {
        sessionLifetime.set(Duration.ofMinutes(5)); // deep inside the 30-minute renewal window
        try (ConnectionCredentials session =
                open(new StorageEndpointPolicy(true), new AssumeRole(ROLE, null, endpoint, "sv"), null)) {
            assertThat(session.provider().resolveCredentials().accessKeyId()).isEqualTo("ASIATEMP");
            refusing.set(true);

            for (int call = 0; call < 5; call++) {
                assertThat(session.provider().resolveCredentials().accessKeyId())
                        .isEqualTo("ASIATEMP");
            }
            awaitUntil(() -> requests.get() > 1, "a renewal was attempted and refused");

            for (int call = 0; call < 5; call++) {
                session.provider().resolveCredentials();
            }
            assertThat(requests.get())
                    .as("a refused STS is not asked again at once")
                    .isEqualTo(2);
        }
    }

    /** Inside the renewal window a request signs with the session it has; only the renewal waits on STS. */
    @Test
    void aRequestInsideTheRenewalWindowDoesNotWaitForSts() {
        sessionLifetime.set(Duration.ofMinutes(5));
        CountDownLatch stsAnswers = new CountDownLatch(1);
        try (ConnectionCredentials session =
                open(new StorageEndpointPolicy(true), new AssumeRole(ROLE, null, endpoint, "sv"), null)) {
            assertThat(session.provider().resolveCredentials().accessKeyId()).isEqualTo("ASIATEMP");
            accessKeyId.set("ASIARENEWED");
            answerHeld.set(stsAnswers);

            assertTimeoutPreemptively(Duration.ofSeconds(2), () -> {
                for (int call = 0; call < 5; call++) {
                    assertThat(session.provider().resolveCredentials().accessKeyId())
                            .isEqualTo("ASIATEMP");
                }
            });
            awaitUntil(() -> requests.get() == 2, "one renewal is in flight");
            session.provider().resolveCredentials();
            assertThat(requests.get()).as("no second renewal beside the first").isEqualTo(2);

            stsAnswers.countDown();
            awaitUntil(
                    () -> session.provider().resolveCredentials().accessKeyId().equals("ASIARENEWED"),
                    "the renewed session replaces the old one");
        } finally {
            stsAnswers.countDown();
        }
    }

    /** An STS that issues sessions shorter than the window is not asked again by every request. */
    @Test
    void aShortSessionIsRenewedAtMostOnceAMinute() {
        sessionLifetime.set(Duration.ofMinutes(5));
        try (ConnectionCredentials session =
                open(new StorageEndpointPolicy(true), new AssumeRole(ROLE, null, endpoint, "sv"), null)) {
            session.provider().resolveCredentials();
            session.provider().resolveCredentials();
            awaitUntil(() -> requests.get() == 2, "the first renewal ran");

            for (int call = 0; call < 5; call++) {
                session.provider().resolveCredentials();
                session.linkProvider().resolveCredentials();
            }
            assertThat(requests.get()).isEqualTo(2);
        }
    }

    /** A link is capped at the session's remaining life, so inside the window it is signed with the renewal. */
    @Test
    void aLinkInsideTheRenewalWindowIsSignedWithTheRenewedSession() {
        sessionLifetime.set(Duration.ofMinutes(5));
        try (ConnectionCredentials session =
                open(new StorageEndpointPolicy(true), new AssumeRole(ROLE, null, endpoint, "sv"), null)) {
            session.provider().resolveCredentials();
            accessKeyId.set("ASIARENEWED");

            assertThat(session.linkProvider().resolveCredentials().accessKeyId())
                    .isEqualTo("ASIARENEWED");
        }
    }

    /** A refused renewal does not cost a link the session it still has. */
    @Test
    void aLinkKeepsTheSessionWhenTheRenewalIsRefused() {
        sessionLifetime.set(Duration.ofMinutes(5));
        try (ConnectionCredentials session =
                open(new StorageEndpointPolicy(true), new AssumeRole(ROLE, null, endpoint, "sv"), null)) {
            session.provider().resolveCredentials();
            refusing.set(true);

            for (int link = 0; link < 3; link++) {
                assertThat(session.linkProvider().resolveCredentials().accessKeyId())
                        .isEqualTo("ASIATEMP");
            }
            assertThat(requests.get())
                    .as("one refused renewal, then the retry pause")
                    .isEqualTo(2);
        }
    }

    /** Requests that all need a session share one STS call, and its refusal, rather than queueing. */
    @Test
    void requestsWaitingForASessionShareOneStsCall() throws InterruptedException {
        refusing.set(true);
        CountDownLatch stsAnswers = new CountDownLatch(1);
        answerHeld.set(stsAnswers);
        AtomicInteger refused = new AtomicInteger();
        try (ConnectionCredentials session =
                open(new StorageEndpointPolicy(true), new AssumeRole(ROLE, null, endpoint, "sv"), null)) {
            List<Thread> waiting = new ArrayList<>();
            for (int request = 0; request < 5; request++) {
                waiting.add(Thread.ofVirtual().start(() -> {
                    try {
                        session.provider().resolveCredentials();
                    } catch (StorageException refusal) {
                        refused.incrementAndGet();
                    }
                }));
            }
            awaitUntil(
                    () -> requests.get() == 1
                            && waiting.stream().allMatch(request -> request.getState() == Thread.State.WAITING),
                    "every request waits on the one STS call");
            stsAnswers.countDown();
            for (Thread request : waiting) {
                request.join(Duration.ofSeconds(5));
            }

            assertThat(refused.get()).isEqualTo(5);
            assertThat(requests.get()).isEqualTo(1);
        } finally {
            stsAnswers.countDown();
        }
    }

    private static void awaitUntil(BooleanSupplier condition, String description) {
        Instant deadline = Instant.now().plusSeconds(5);
        while (!condition.getAsBoolean()) {
            assertThat(Instant.now()).as(description).isBefore(deadline);
            LockSupport.parkNanos(Duration.ofMillis(20).toNanos());
        }
    }

    private static void awaitUninterrupted(CountDownLatch latch) {
        try {
            latch.await();
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    /** A session too close to expiry to use is renewed in the request, so a refusal reaches the caller. */
    @Test
    void onceTheSessionIsAboutToExpireTheRefusalSurfaces() {
        sessionLifetime.set(Duration.ofSeconds(2));
        try (ConnectionCredentials session =
                open(new StorageEndpointPolicy(true), new AssumeRole(ROLE, null, endpoint, "sv"), null)) {
            session.provider().resolveCredentials();
            refusing.set(true);

            assertThatThrownBy(() -> session.provider().resolveCredentials())
                    .isInstanceOfSatisfying(StorageException.class, e -> {
                        assertThat(e.getErrorCode()).isEqualTo(RoleSessionOpener.ASSUME_ROLE_DENIED);
                        assertThat(RoleSessionOpener.fieldOf(e)).isEqualTo("roleArn");
                    });
        }
    }
}
