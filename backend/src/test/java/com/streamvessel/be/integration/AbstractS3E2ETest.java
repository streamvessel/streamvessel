package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.hamcrest.Matchers.allOf;
import static org.hamcrest.Matchers.endsWith;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.startsWith;

import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.repository.ConnectionShareRepository;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.ShareInvitationRepository;
import com.streamvessel.be.repository.ShareNotificationSendRepository;
import com.streamvessel.be.repository.ShareRecipientRepository;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.storage.azure.AzuriteSupport;
import io.restassured.RestAssured;
import io.restassured.filter.cookie.CookieFilter;
import io.restassured.http.ContentType;
import io.restassured.response.Response;
import io.restassured.specification.RequestSpecification;
import java.util.UUID;
import org.hamcrest.Matcher;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.core.task.SyncTaskExecutor;
import org.springframework.core.task.TaskExecutor;
import org.springframework.test.context.ActiveProfiles;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.NoSuchKeyException;
import software.amazon.awssdk.services.s3.model.S3Exception;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles({"flyway-it", "e2e"})
@Import({
    MiniStackTestConfiguration.class,
    TestLoginConfiguration.class,
    AbstractS3E2ETest.ShareNotificationTestConfig.class,
    WebhookTargetTestConfiguration.class
})
public abstract class AbstractS3E2ETest extends AbstractPostgresIT {

    @TestConfiguration
    static class ShareNotificationTestConfig {
        /** {@code @Primary} overrides whatever app.email.provider selected — one mechanism, not
         *  two. A different bean name, so this is a second candidate rather than an override. */
        @Bean
        @Primary
        CapturingEmailSender capturingEmailSender() {
            return new CapturingEmailSender();
        }

        /**
         * The only {@code shareNotificationExecutor} in this context: production's carries
         * {@code @Profile("!e2e")}, so there is no duplicate bean name and no override flag.
         * {@code applicationTaskExecutor} is left alone, which matters because this context boots
         * the MCP transport and that depends on servlet async. baseSetUp asserts the resolution
         * anyway — a wrong one would leave sends asynchronous and make the account-oracle guard flaky
         * rather than red.
         */
        @Bean("shareNotificationExecutor")
        TaskExecutor shareNotificationExecutor() {
            return new SyncTaskExecutor();
        }
    }

    @LocalServerPort
    private int port;

    @Autowired
    protected UserRepository userRepository;

    @Autowired
    protected S3ConnectionRepository s3ConnectionRepository;

    @Autowired
    protected ConnectionShareRepository connectionShareRepository;

    @Autowired
    protected ShareRecipientRepository shareRecipientRepository;

    @Autowired
    protected ShareNotificationSendRepository shareNotificationSendRepository;

    @Autowired
    protected ShareInvitationRepository shareInvitationRepository;

    @Autowired
    protected CapturingEmailSender capturingEmailSender;

    @Autowired
    @Qualifier("shareNotificationExecutor")
    protected TaskExecutor shareNotificationExecutor;

    @Autowired
    protected S3ConnectionService s3ConnectionService;

    @BeforeEach
    protected void baseSetUp() {
        RestAssured.port = port;
        RestAssured.basePath = "/be";
        // Shares deliberately outlive their connection, so they need clearing in their own right.
        connectionShareRepository.deleteAll();
        // So do ledger rows, and the send log is what the windowed mail ceilings count.
        shareRecipientRepository.deleteAll();
        shareNotificationSendRepository.deleteAll();
        // And invitation rows, which gate access and outlive their connection too.
        shareInvitationRepository.deleteAll();
        s3ConnectionRepository.deleteAll();
        userRepository.deleteAll();
        capturingEmailSender.clear();

        // A wrong-direction bean resolution would leave sends asynchronous and make the account-oracle
        // guard flaky rather than red. Fail loudly instead.
        org.assertj.core.api.Assertions.assertThat(shareNotificationExecutor).isInstanceOf(SyncTaskExecutor.class);
    }

    /** A session carrying the cookie jar (JSESSIONID + XSRF-TOKEN) and the CSRF token value. */
    protected record Session(CookieFilter cookies, String csrf) {}

    /** Authenticates over the socket via the test-login endpoint and primes a CSRF token. */
    protected Session login(String email) {
        CookieFilter cookies = new CookieFilter();
        given().filter(cookies)
                .queryParam("email", email)
                .when()
                .post("/test/login")
                .then()
                .statusCode(200);
        // CookieCsrfFilter writes X-XSRF-TOKEN on every response (same value as the
        // XSRF-TOKEN cookie). The cookie itself is emitted by CookieCsrfTokenRepository
        // on the first request (POST /test/login) and is thereafter carried by CookieFilter.
        // We read the token from the primer GET's response header because it is always
        // present, whereas the Set-Cookie is only written when the token is first generated.
        Response primer = given().filter(cookies).when().get("/api/s3/connections");
        return new Session(cookies, primer.header("X-XSRF-TOKEN"));
    }

    /** Request spec carrying the session cookies + CSRF header (harmless on GETs). */
    /**
     * Grants {@code recipientEmail} the bucket at {@code permission}, with {@code history} when it
     * is not null, and has {@code recipient} accept it.
     */
    protected void shareAndAccept(
            Session owner,
            UUID connectionId,
            String bucket,
            String recipientEmail,
            Session recipient,
            String permission,
            String history) {
        String historyField = history == null ? "" : ",\"history\":\"" + history + "\"";
        as(owner)
                .contentType(ContentType.JSON)
                .body("""
                      {"connectionId":"%s","recipientEmail":"%s","bucket":"%s","keyPrefix":"","permission":"%s"%s}
                      """.formatted(connectionId, recipientEmail, bucket, permission, historyField))
                .when()
                .post("/api/s3/shares")
                .then()
                .statusCode(200)
                .body("history", equalTo(history == null ? "NONE" : history));
        as(recipient)
                .when()
                .post("/api/s3/shares/received/" + connectionId + "/accept")
                .then()
                .statusCode(204);
    }

    protected RequestSpecification as(Session session) {
        return given().filter(session.cookies()).header("X-XSRF-TOKEN", session.csrf());
    }

    protected Long seedUser(String email) {
        User user = new User();
        user.setEmail(email);
        user.setAcceptedTermsOfService(true);
        return userRepository.save(user).getId();
    }

    /**
     * Seeds one unrestricted connection (credentials point at MiniStack) and returns its id. Its
     * bucket picker answers from a live {@code ListBuckets}, which is every bucket the shared
     * container has — assert what a listing contains, not what it equals.
     */
    protected UUID seedConnection(Long userId, String name) {
        return seedConnectionWith(userId, name, MiniStackSupport.CONTAINER.getEndpoint());
    }

    /** A connection the owner restricted to one {@code bucket/prefix/}, enforced on every request. */
    protected UUID seedScopedConnection(Long userId, String name, String bucketPath) {
        S3ConnectionDto dto = connectionDto(name, MiniStackSupport.CONTAINER.getEndpoint());
        dto.setBucketPath(bucketPath);
        return seedConnectionWith(userId, dto);
    }

    /** @param endpoint overridable so a test can point a connection somewhere unreachable */
    protected UUID seedConnectionWith(Long userId, String name, String endpoint) {
        return seedConnectionWith(userId, connectionDto(name, endpoint));
    }

    /** An Azure connection on Azurite; {@code secret} is the account key or a SAS token. */
    protected UUID seedAzureConnection(Long userId, String name, String secret) {
        return seedAzureConnection(userId, name, AzuriteSupport.ACCOUNT, AzuriteSupport.ENDPOINT, secret);
    }

    protected UUID seedAzureConnection(Long userId, String name, String account, String endpoint, String secret) {
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setConnector(Connector.AZURE);
        dto.setAccessKey(account);
        dto.setSecretKey(secret);
        dto.setServiceEndpoint(endpoint);
        dto.setConnectionName(name);
        dto.setCorsAllowed(false);
        return seedConnectionWith(userId, dto);
    }

    private UUID seedConnectionWith(Long userId, S3ConnectionDto dto) {
        return s3ConnectionService
                .createConnection(userId, dto, "http://localhost")
                .connection()
                .getId();
    }

    private static S3ConnectionDto connectionDto(String name, String endpoint) {
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setAccessKey(MiniStackSupport.CONTAINER.getAccessKey());
        dto.setSecretKey(MiniStackSupport.CONTAINER.getSecretKey());
        dto.setServiceEndpoint(endpoint);
        dto.setConnectionName(name);
        dto.setCorsAllowed(false);
        return dto;
    }

    /** Raw admin S3 client against MiniStack — for fixtures/assertions only. */
    protected S3Client adminS3() {
        return MiniStackTestConfiguration.adminClient();
    }

    protected void freshBucket(String bucket) {
        S3TestFixtures.freshBucket(adminS3(), bucket);
    }

    /** Server-side existence check (v2 has no {@code doesObjectExist}) for e2e assertions. */
    protected boolean objectExists(String bucket, String key) {
        try {
            adminS3().headObject(b -> b.bucket(bucket).key(key));
            return true;
        } catch (NoSuchKeyException e) {
            return false;
        } catch (S3Exception e) {
            if (e.statusCode() == 404) {
                return false;
            }
            throw e;
        }
    }

    /** Reads an object's full content for a byte-for-byte assertion against the uploaded payload. */
    protected byte[] readObject(String bucket, String key) {
        return adminS3().getObjectAsBytes(b -> b.bucket(bucket).key(key)).asByteArray();
    }

    /** The 401 challenge on /mcp, naming this deployment's metadata URL, followed by {@code suffix}. */
    protected static Matcher<String> bearerChallenge(String suffix) {
        return allOf(
                startsWith("Bearer resource_metadata=\"http://localhost:"),
                endsWith("/be/.well-known/oauth-protected-resource/mcp\"" + suffix));
    }
}
