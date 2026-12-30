package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.owner.SignUpClosedException;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.account.S3ConnectionService;
import io.restassured.RestAssured;
import io.restassured.http.ContentType;
import io.restassured.response.Response;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/** A server set up for one owner: their storage is connected at start-up, and strangers cannot join. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles({"flyway-it", "e2e"})
class ClosedSignUpE2ETest extends AbstractPostgresIT {

    private static final String OWNER = "closed-server-owner@example.com";
    private static final String STRANGER = "closed-server-stranger@example.com";

    @DynamicPropertySource
    static void ownersServer(DynamicPropertyRegistry registry) {
        registry.add("app.auth.sign-up.enabled", () -> "false");
        registry.add("app.storage.allow-private-endpoints", () -> "true");
        registry.add("app.owner.email", () -> OWNER);
        registry.add("app.owner.storage.endpoints", () -> MiniStackSupport.CONTAINER.getEndpoint());
        registry.add("app.owner.storage.access-key", () -> MiniStackSupport.CONTAINER.getAccessKey());
        registry.add("app.owner.storage.secret-key", () -> MiniStackSupport.CONTAINER.getSecretKey());
        registry.add("app.owner.storage.name", () -> "Spaces");
    }

    @TestConfiguration
    static class Config {
        @Bean
        @Primary
        CapturingEmailSender capturingEmailSender() {
            return new CapturingEmailSender();
        }
    }

    @LocalServerPort
    private int port;

    @Autowired
    private CapturingEmailSender emailSender;

    @Autowired
    private UserRepository users;

    @Autowired
    private UserService userService;

    @Autowired
    private S3ConnectionService connections;

    /** The database is shared by every test class, and this owner is made with the context, once. */
    @AfterAll
    static void removeTheOwner(@Autowired JdbcTemplate jdbcTemplate) {
        jdbcTemplate.execute("TRUNCATE login_challenges, users RESTART IDENTITY CASCADE");
    }

    @Test
    void theOwnersStorageIsConnectedBeforeTheySignIn() {
        var owner = users.findFirstByEmailIgnoreCaseOrderByIdAsc(OWNER).orElseThrow();

        assertThat(connections.getConnections(owner.getId())).singleElement().satisfies(connection -> {
            assertThat(connection.getConnectionName()).isEqualTo("Spaces");
            assertThat(connection.isCorsAllowed()).isTrue();
        });
    }

    @Test
    void aStrangerWithAWorkingCodeIsToldSignUpIsClosed() {
        Response refused = signIn(STRANGER);

        assertThat(refused.statusCode()).isEqualTo(403);
        assertThat(refused.jsonPath().getString("errorCode")).isEqualTo("SignUpClosed");
        assertThat(users.findFirstByEmailIgnoreCaseOrderByIdAsc(STRANGER)).isEmpty();
        assertThatThrownBy(() -> userService.resolveOrCreateByEmail(STRANGER))
                .isInstanceOf(SignUpClosedException.class);
    }

    @Test
    void theOwnerSignsIn() {
        assertThat(signIn(OWNER).statusCode()).isEqualTo(200);
    }

    /** The packaged clients' sign-in, which needs no CSRF token. */
    private Response signIn(String email) {
        emailSender.clear();
        request("{\"email\":\"" + email + "\"}", "/auth/token/otp/request");
        return request("{\"email\":\"" + email + "\",\"code\":\"" + emailSender.lastCode() + "\"}", "/auth/token/otp");
    }

    private Response request(String body, String path) {
        return RestAssured.given()
                .port(port)
                .basePath("/be")
                .contentType(ContentType.JSON)
                .body(body)
                .post(path);
    }
}
