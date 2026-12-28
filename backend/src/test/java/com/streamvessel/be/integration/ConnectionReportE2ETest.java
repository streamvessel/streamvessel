package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.equalTo;

import com.streamvessel.be.repository.ConnectionReportRepository;
import io.restassured.specification.RequestSpecification;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.ActiveProfiles;

/**
 * The extension's actual conditions: no session, no CSRF token, an extension Origin. Extends the
 * Postgres harness directly — no S3, MiniStack or login involved.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles({"flyway-it", "e2e"})
class ConnectionReportE2ETest extends AbstractPostgresIT {

    private static final String PATH = "/support/connection-report";
    private static final String EXTENSION_ORIGIN = "chrome-extension://e2e-test-extension";

    @LocalServerPort
    private int port;

    @Autowired
    private ConnectionReportRepository repository;

    @BeforeEach
    void clean() {
        // The container is JVM-wide, so rows outlive a test class unless they are cleared.
        repository.deleteAll();
    }

    private RequestSpecification client(String clientIp) {
        return given().port(port)
                .basePath("/be")
                .header("X-Forwarded-For", clientIp)
                .contentType("application/json");
    }

    private String body(String reportId) {
        return """
                {"reportId":"%s","schemaVersion":1,"createdAt":"2026-08-19T10:00:00Z",
                 "contact":{"email":"reporter@example.com"},
                 "client":{"target":"extension"},
                 "attempts":[{"error":{"name":"NoSuchBucket"},
                              "connection":{"endpoint":"s3.example.com"}}],
                 "omittedAttempts":0}""".formatted(reportId);
    }

    @Test
    void acceptsAReportWithNoSessionNoCsrfTokenAndAnExtensionOrigin() {
        String id = UUID.randomUUID().toString();

        client("203.0.113.10")
                .header("Origin", EXTENSION_ORIGIN)
                .body(body(id))
                .when()
                .post(PATH)
                .then()
                .statusCode(202)
                .body("reportId", equalTo(id));

        assertThat(repository.count()).isEqualTo(1);
        // jsonb round-trips the payload rather than mangling it.
        assertThat(repository.findAll().getFirst().getPayload()).contains("NoSuchBucket");
    }

    @Test
    void acceptsARequestWithNoOriginAtAll() {
        // curl and uptime checks send none; only cross-origin requests carry one.
        client("203.0.113.11")
                .body(body(UUID.randomUUID().toString()))
                .when()
                .post(PATH)
                .then()
                .statusCode(202);
    }

    @Test
    void refusesAForeignOrigin() {
        // The e2e profile pins app.chrome-extension.id, so the global /** CORS mapping is active
        // here and an unmatched Origin fails it. Production leaves the id unset.
        client("203.0.113.12")
                .header("Origin", "https://evil.example.com")
                .body(body(UUID.randomUUID().toString()))
                .when()
                .post(PATH)
                .then()
                .statusCode(403);
    }

    @Test
    void refusesANonJsonContentType() {
        given().port(port)
                .basePath("/be")
                .header("X-Forwarded-For", "203.0.113.13")
                .contentType("text/plain")
                .body(body(UUID.randomUUID().toString()))
                .when()
                .post(PATH)
                .then()
                .statusCode(415)
                .body("error", equalTo("unsupported_media_type"));
    }

    @Test
    void theSameReportIdTwiceIsAcceptedTwiceAndStoredOnce() {
        String id = UUID.randomUUID().toString();

        client("203.0.113.14").body(body(id)).when().post(PATH).then().statusCode(202);
        client("203.0.113.14")
                .body(body(id))
                .when()
                .post(PATH)
                .then()
                .statusCode(202)
                .body("reportId", equalTo(id));

        assertThat(repository.count()).isEqualTo(1);
    }

    @Test
    void refusesAnEnvelopeViolation() {
        client("203.0.113.15")
                .body("{\"reportId\":\"not-a-uuid\"}")
                .when()
                .post(PATH)
                .then()
                .statusCode(400)
                .body("error", equalTo("invalid_report_id"));
    }

    @Test
    void refusesAnEmptyBody() {
        // Fails during @RequestBody resolution, before the handler's own checks — the shape has to
        // survive that too, or the extension logs an error code it has never seen.
        client("203.0.113.20").when().post(PATH).then().statusCode(400).body("error", equalTo("invalid_body"));
    }

    @Test
    void refusesAUtf16BodyRatherThanFailingOnTheInsert() {
        // Jackson auto-detects the charset: these bytes parse, so the envelope and the NUL walk
        // both pass, and only Postgres notices — a 500 anyone can trigger and nothing rate-limits.
        client("203.0.113.21")
                .body(body(UUID.randomUUID().toString()).getBytes(StandardCharsets.UTF_16LE))
                .when()
                .post(PATH)
                .then()
                .statusCode(400)
                .body("error", equalTo("invalid_body"));

        assertThat(repository.count()).isZero();
    }

    @Test
    void storesNonAsciiContentIntact() {
        // The strict decode must not cost legitimate international content.
        String id = UUID.randomUUID().toString();
        String json = """
                {"reportId":"%s","schemaVersion":1,"contact":{"email":"reporter@example.com"},
                 "attempts":[{"error":{"message":"Zoë — échec 名前 ✓"}}]}""".formatted(id);

        client("203.0.113.22")
                .body(json.getBytes(StandardCharsets.UTF_8))
                .when()
                .post(PATH)
                .then()
                .statusCode(202);

        assertThat(repository.findAll().getFirst().getPayload()).contains("Zoë — échec 名前 ✓");
    }

    @Test
    void refusesAnOutOfRangeSchemaVersionInShapeRatherThanFiveHundred() {
        // Jackson 3's asInt() throws on a LongNode instead of truncating, and that escaped every
        // @ExceptionHandler here: the caller got Boot's default /error 500 — the very shape the
        // three handlers exist to prevent — before any query ran, so no ceiling bounded the rate.
        String json = """
                {"reportId":"%s","schemaVersion":4294967297,
                 "contact":{"email":"reporter@example.com"},"attempts":[]}""".formatted(UUID.randomUUID());

        client("203.0.113.23")
                .body(json.getBytes(StandardCharsets.UTF_8))
                .when()
                .post(PATH)
                .then()
                .statusCode(400)
                .body("error", equalTo("invalid_schema_version"));

        assertThat(repository.count()).isZero();
    }

    @Test
    void refusesALoneSurrogateRatherThanFailingOnTheInsert() {
        // Jackson parses the escape; jsonb answers "invalid input syntax for type json". The client
        // truncates by UTF-16 code unit, so a cut through an emoji produces exactly this — and the
        // report then failed on every retry, losing the diagnostic for good.
        String json = """
                {"reportId":"%s","schemaVersion":1,"contact":{"email":"reporter@example.com"},
                 "attempts":[{"error":{"message":"key was \\ud83d"}}]}""".formatted(UUID.randomUUID());

        client("203.0.113.24")
                .body(json.getBytes(StandardCharsets.UTF_8))
                .when()
                .post(PATH)
                .then()
                .statusCode(400)
                .body("error", equalTo("invalid_payload"));

        assertThat(repository.count()).isZero();
    }

    @Test
    void storesAnAstralCharacterIntact() {
        // The half of the surrogate fix that matters most: a well-formed pair is legitimate content
        // and has to survive the walk and round-trip out of the jsonb column unchanged.
        String id = UUID.randomUUID().toString();
        String json = """
                {"reportId":"%s","schemaVersion":1,"contact":{"email":"reporter@example.com"},
                 "attempts":[{"error":{"message":"bucket 🪣 missing 😀"},
                              "connection":{"endpoint":"s3.example.com"}}]}""".formatted(id);

        client("203.0.113.25")
                .body(json.getBytes(StandardCharsets.UTF_8))
                .when()
                .post(PATH)
                .then()
                .statusCode(202);

        assertThat(repository.findAll().getFirst().getPayload()).contains("bucket 🪣 missing 😀");
    }

    @Test
    void refusesANumberPostgresNumericCannotHold() {
        // 1e1000000 overflows numeric and 1e-1000000 underruns its scale; both are 22003 on the
        // insert, which stores no row and so raises no count any ceiling reads.
        for (String bad : new String[] {"1e1000000", "1e-1000000"}) {
            String json = """
                    {"reportId":"%s","schemaVersion":1,"contact":{"email":"reporter@example.com"},
                     "attempts":[{"error":{"retryAfter":%s}}]}""".formatted(UUID.randomUUID(), bad);

            client("203.0.113.26")
                    .body(json.getBytes(StandardCharsets.UTF_8))
                    .when()
                    .post(PATH)
                    .then()
                    .statusCode(400)
                    .body("error", equalTo("invalid_payload"));
        }

        assertThat(repository.count()).isZero();
    }

    @Test
    void refusesABodyOverTheCap() {
        String huge = "x".repeat(262145);
        client("203.0.113.16")
                .body("{\"pad\":\"" + huge + "\"}")
                .when()
                .post(PATH)
                .then()
                .statusCode(413)
                .body("error", equalTo("too_large"));
    }

    @Test
    void refusesTheSixthReportFromOneAddress() {
        for (int i = 0; i < 5; i++) {
            client("203.0.113.17")
                    .body(body(UUID.randomUUID().toString()))
                    .when()
                    .post(PATH)
                    .then()
                    .statusCode(202);
        }

        client("203.0.113.17")
                .body(body(UUID.randomUUID().toString()))
                .when()
                .post(PATH)
                .then()
                .statusCode(429)
                .body("error", equalTo("rate_limited"));

        assertThat(repository.count()).isEqualTo(5);
    }
}
