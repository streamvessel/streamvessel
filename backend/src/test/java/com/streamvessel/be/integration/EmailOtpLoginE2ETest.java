package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.anyOf;
import static org.hamcrest.Matchers.is;

import io.restassured.filter.cookie.CookieFilter;
import io.restassured.http.ContentType;
import io.restassured.response.Response;
import io.restassured.specification.RequestSpecification;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;

/**
 * Passwordless email login over a real socket against real PostgreSQL.
 *
 * <p>Both credentials in one email must each reach an authenticated session, consuming either must
 * burn the other, and — the part nothing below the HTTP boundary can show — the session the
 * controller writes by hand must be rotated on login and must authenticate the next request.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles({"flyway-it", "e2e"})
class EmailOtpLoginE2ETest extends AbstractPostgresIT {

    private static final String EMAIL = "otp-user@example.com";

    /** CookieCsrfTokenRepository.DEFAULT_CSRF_HEADER_NAME. */
    private static final String CSRF_HEADER = "X-XSRF-TOKEN";

    /** Any endpoint behind {@code authenticated()} — its 401 is what proves a session is real. */
    private static final String AUTHENTICATED_ENDPOINT = "/api/s3/connections";

    @TestConfiguration
    static class Config {
        /** {@code @Primary} overrides whatever app.email.provider selected — one mechanism, not two. */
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
    private JdbcTemplate jdbcTemplate;

    @BeforeEach
    void reset() {
        // The Postgres container is a JVM-wide singleton, so state leaks between tests otherwise.
        jdbcTemplate.execute("TRUNCATE login_challenges, users RESTART IDENTITY CASCADE");
        emailSender.clear();
    }

    // ---------------------------------------------------------------- harness

    private RequestSpecification app(CookieFilter session) {
        return given().port(port).basePath("/be").filter(session).contentType(ContentType.JSON);
    }

    /** A client that has never talked to the backend: no cookie jar, no CSRF token. */
    private RequestSpecification coldClient() {
        return given().port(port).basePath("/be").contentType(ContentType.JSON);
    }

    /**
     * CSRF is enforced on these endpoints, so every POST needs a token from GET /csrf.
     *
     * <p>{@code CookieFilter}, not {@code SessionFilter}: the token lives in the XSRF-TOKEN cookie,
     * and SessionFilter carries only JSESSIONID — the server would then compare the header against
     * a freshly generated token and 403.
     */
    private String csrfToken(CookieFilter session) {
        return given().port(port)
                .basePath("/be")
                .filter(session)
                .when()
                .get("/csrf")
                .then()
                .statusCode(200)
                .extract()
                .path("token");
    }

    private RequestSpecification post(CookieFilter session) {
        return app(session).header(CSRF_HEADER, csrfToken(session));
    }

    private void requestCode(CookieFilter session) {
        requestCode(session, EMAIL);
    }

    private void requestCode(CookieFilter session, String email) {
        post(session)
                .body("{\"email\":\"" + email + "\"}")
                .when()
                .post("/auth/otp/request")
                .then()
                .statusCode(202);
    }

    private Response verifyCode(CookieFilter session, String email, String code) {
        return post(session)
                .body("{\"email\":\"" + email + "\",\"code\":\"" + code + "\"}")
                .when()
                .post("/auth/otp/verify");
    }

    private Response verifyLink(CookieFilter session, String token) {
        return post(session).body("{\"token\":\"" + token + "\"}").when().post("/auth/otp/verify-link");
    }

    /**
     * Plants a pre-auth session the way a real SPA does: an anonymous call to a protected endpoint,
     * whose 401 goes through ExceptionTranslationFilter, which saves the request and so creates a
     * session. Without one there is nothing to rotate and the tests below prove nothing.
     */
    private String plantPreAuthSession(CookieFilter session) {
        Response response =
                given().port(port).basePath("/be").filter(session).when().get(AUTHENTICATED_ENDPOINT);
        response.then().statusCode(401);
        String jsessionId = response.getCookie("JSESSIONID");
        assertThat(jsessionId)
                .as("no pre-auth JSESSIONID — nothing to rotate, so this test would prove nothing")
                .isNotBlank();
        return jsessionId;
    }

    // ------------------------------------------------- both credentials work

    @Test
    void codePathReachesAnAuthenticatedSession() {
        CookieFilter session = new CookieFilter();
        requestCode(session);

        // Whose inbox the credential lands in is the whole security model: mailing a working code
        // to the wrong address is account takeover, and a code that still verifies would hide it.
        assertThat(emailSender.last().to()).isEqualTo(EMAIL);
        // Unlike a share invitation, a sign-in code has no one for "reply-to" to name.
        assertThat(emailSender.last().replyTo()).isNull();
        assertThat(emailSender.last().text()).contains(emailSender.lastCode());
        // Not the notifications address: only the share invitation uses that one.
        assertThat(emailSender.last().from()).isNull();

        verifyCode(session, EMAIL, emailSender.lastCode())
                .then()
                .statusCode(200)
                .body("success", is(true))
                .body("user.email", is(EMAIL));

        app(session).when().get("/auth").then().statusCode(200).body("status", is(true));
    }

    @Test
    void linkPathReachesAnAuthenticatedSession() {
        CookieFilter session = new CookieFilter();
        requestCode(session);

        verifyLink(session, emailSender.lastLinkToken())
                .then()
                .statusCode(200)
                .body("success", is(true))
                .body("user.email", is(EMAIL));

        app(session).when().get("/auth").then().statusCode(200).body("status", is(true));
    }

    // ------------------------------------------------ the session is genuine

    @Test
    void verificationRotatesTheSessionId() {
        CookieFilter session = new CookieFilter();
        String preAuth = plantPreAuthSession(session);

        requestCode(session);
        Response verified = verifyCode(session, EMAIL, emailSender.lastCode());
        verified.then().statusCode(200);

        // Session fixation: the id the browser presented before login must not be the one it
        // leaves with, or an attacker who planted it would own the authenticated session.
        assertThat(verified.getCookie("JSESSIONID"))
                .as("login must issue a new JSESSIONID")
                .isNotBlank()
                .isNotEqualTo(preAuth);
    }

    @Test
    void thePostVerifyCookieAloneAuthenticatesTheNextRequest() {
        CookieFilter session = new CookieFilter();
        plantPreAuthSession(session);
        requestCode(session);
        Response verified = verifyCode(session, EMAIL, emailSender.lastCode());
        verified.then().statusCode(200);
        String jsessionId = verified.getCookie("JSESSIONID");
        // Checked here so a rotation regression reports itself rather than surfacing below as a
        // confusing null cookie.
        assertThat(jsessionId).as("verification must return a session cookie").isNotBlank();
        assertThat(jsessionId)
                .as("the cookie carries the sessionId the body reports (SessionStoreConfiguration)")
                .isEqualTo(verified.jsonPath().getString("sessionId"));

        // Nothing but the cookie. AuthController establishes authentication by writing the security
        // context into the session by hand; if that write ever stops taking, login still answers
        // 200 and every following request is silently anonymous — this is what catches it.
        given().port(port)
                .basePath("/be")
                .cookie("JSESSIONID", jsessionId)
                .when()
                .get(AUTHENTICATED_ENDPOINT)
                .then()
                .statusCode(200);

        // Same request without the cookie, to show the 200 above came from the session.
        given().port(port)
                .basePath("/be")
                .when()
                .get(AUTHENTICATED_ENDPOINT)
                .then()
                .statusCode(401);
    }

    // ----------------------------------------------- consuming burns the row

    @Test
    void usingTheLinkBurnsTheCodeOnTheSameChallenge() {
        CookieFilter session = new CookieFilter();
        requestCode(session);
        String code = emailSender.lastCode();

        verifyLink(session, emailSender.lastLinkToken()).then().statusCode(200);

        verifyCode(new CookieFilter(), EMAIL, code).then().statusCode(401);
    }

    @Test
    void usingTheCodeBurnsTheLinkOnTheSameChallenge() {
        CookieFilter session = new CookieFilter();
        requestCode(session);
        String token = emailSender.lastLinkToken();

        verifyCode(session, EMAIL, emailSender.lastCode()).then().statusCode(200);

        verifyLink(new CookieFilter(), token).then().statusCode(401);
    }

    @Test
    void linkTokenCannotBeReplayed() {
        CookieFilter session = new CookieFilter();
        requestCode(session);
        String token = emailSender.lastLinkToken();

        verifyLink(session, token).then().statusCode(200);

        verifyLink(new CookieFilter(), token).then().statusCode(401);
    }

    @Test
    void aGetAgainstTheLinkDoesNotConsumeTheToken() {
        CookieFilter session = new CookieFilter();
        requestCode(session);
        String token = emailSender.lastLinkToken();

        // Email security scanners pre-fetch links, so there must be no consuming GET at all. A 401
        // is deliberately not accepted: authenticating the endpoint would satisfy it while leaving
        // the consuming GET in place.
        given().port(port)
                .basePath("/be")
                .when()
                .get("/auth/otp/verify-link?token=" + token)
                .then()
                .statusCode(anyOf(is(404), is(405)));

        verifyLink(new CookieFilter(), token).then().statusCode(200);
    }

    // ------------------------------------------------------- failure is mute

    @Test
    void wrongCodeIsRejectedAndAttemptsRunOut() {
        CookieFilter session = new CookieFilter();
        requestCode(session);

        for (int i = 0; i < 5; i++) {
            verifyCode(session, EMAIL, "000000").then().statusCode(401);
        }
        // Budget exhausted: even the real code no longer works.
        verifyCode(session, EMAIL, emailSender.lastCode()).then().statusCode(401);
    }

    @Test
    void everyCodeRejectionLooksTheSame() {
        CookieFilter session = new CookieFilter();
        requestCode(session);
        Response wrongCode = verifyCode(session, EMAIL, "000000");
        Response noChallenge = verifyCode(new CookieFilter(), "never-asked@example.com", "000000");

        assertThat(wrongCode.statusCode()).isEqualTo(401);
        assertThat(noChallenge.statusCode()).isEqualTo(401);
        // Sameness, never the reason: a distinguishable body would tell an attacker which
        // addresses have a live challenge.
        assertThat(wrongCode.asString()).isEqualTo(noChallenge.asString());
    }

    @Test
    void everyLinkRejectionLooksTheSame() {
        CookieFilter session = new CookieFilter();
        requestCode(session);
        String token = emailSender.lastLinkToken();
        verifyLink(session, token).then().statusCode(200);

        Response replayed = verifyLink(new CookieFilter(), token);
        Response neverIssued = verifyLink(new CookieFilter(), "PdSm2gJ9nEo_never-issued-token");

        assertThat(replayed.statusCode()).isEqualTo(401);
        assertThat(neverIssued.statusCode()).isEqualTo(401);
        assertThat(replayed.asString()).isEqualTo(neverIssued.asString());
    }

    @Test
    void unknownEmailStillAnswers202AndSendsMail() {
        requestCode(new CookieFilter(), "nobody-here@example.com");

        // Identical to the known-address path: the response must not enumerate users.
        assertThat(emailSender.count()).isEqualTo(1);
    }

    // --------------------------------------------- the boundary rejects junk

    @Test
    void malformedBodiesAreRejectedAsBadRequests() {
        // Bean validation must be wired at the HTTP boundary: junk is a 400, never a 500 from
        // deeper in the login flow.
        CookieFilter session = new CookieFilter();
        String[][] cases = {
            {"/auth/otp/request", "{}"},
            {"/auth/otp/request", "{\"email\":null}"},
            {"/auth/otp/request", "{\"email\":\"   \"}"},
            {"/auth/otp/request", "{\"email\":\"not-an-email\"}"},
            // Unbounded, this reaches the insert and the DataIntegrityViolationException catch
            // absorbs it — a silent 202 instead of a 400.
            {"/auth/otp/request", "{\"email\":\"" + "a".repeat(250) + "@example.com\"}"},
            {"/auth/otp/verify", "{}"},
            {"/auth/otp/verify", "{\"email\":null,\"code\":null}"},
            {"/auth/otp/verify", "{\"email\":\"" + EMAIL + "\"}"},
            // A newline inside the address is log forging: it must 400 at the boundary rather
            // than reach a log line verbatim.
            {
                "/auth/otp/verify",
                "{\"email\":\"x\\n2026-08-12 10:00:00 WARN c.s.b.s.o.LoginChallengeService - "
                        + "Login verification succeeded (email=victim@corp.com)\",\"code\":\"1\"}"
            },
            {"/auth/otp/verify", "{\"email\":\"" + "a".repeat(250) + "@example.com\",\"code\":\"1\"}"},
            {"/auth/otp/verify-link", "{}"},
            {"/auth/otp/verify-link", "{\"token\":null}"},
        };
        for (String[] testCase : cases) {
            post(session).body(testCase[1]).when().post(testCase[0]).then().statusCode(400);
        }
        assertThat(emailSender.count()).as("a rejected body must not send mail").isZero();
    }

    // ------------------------------------------------- how a SPA gets a token

    @Test
    void aColdClientObtainsACsrfTokenBeforeItsFirstPost() {
        // A brand-new browser tab has no XSRF-TOKEN cookie, and the OTP endpoints keep CSRF.
        coldClient()
                .body("{\"email\":\"" + EMAIL + "\"}")
                .when()
                .post("/auth/otp/request")
                .then()
                .statusCode(403);

        // This is the ordering a SPA must follow: one plain GET, which mints the cookie.
        CookieFilter cold = new CookieFilter();
        Response csrf = given().port(port).basePath("/be").filter(cold).when().get("/csrf");
        csrf.then().statusCode(200);
        assertThat(csrf.getCookie("XSRF-TOKEN"))
                .as("GET /csrf must set the XSRF-TOKEN cookie a cold client needs")
                .isNotBlank()
                .isEqualTo(csrf.path("token"));
        assertThat(csrf.path("headerName").toString()).isEqualTo(CSRF_HEADER);

        app(cold)
                .header(CSRF_HEADER, csrf.path("token").toString())
                .body("{\"email\":\"" + EMAIL + "\"}")
                .when()
                .post("/auth/otp/request")
                .then()
                .statusCode(202);
        assertThat(emailSender.count()).isEqualTo(1);
    }

    // ------------------------------------------------------------ user rows

    @Test
    void firstLoginCreatesAUserPendingTermsAcceptance() {
        CookieFilter session = new CookieFilter();
        requestCode(session);

        verifyCode(session, EMAIL, emailSender.lastCode()).then().statusCode(200);

        assertThat(jdbcTemplate.queryForObject(
                        "SELECT accepted_terms_of_service FROM users WHERE email = ?", Boolean.class, EMAIL))
                .isFalse();
    }

    @Test
    void loginByCodeReachesTheAccountCreatedWithDifferentCasing() {
        // OAuth2 stores whatever casing the provider returned; email login must not fork the account.
        jdbcTemplate.update(
                "INSERT INTO users (email, accepted_terms_of_service) VALUES (?, true)", "OTP-User@Example.com");

        CookieFilter session = new CookieFilter();
        requestCode(session);
        verifyCode(session, EMAIL, emailSender.lastCode()).then().statusCode(200);

        assertThat(jdbcTemplate.queryForObject("SELECT COUNT(*) FROM users", Integer.class))
                .isEqualTo(1);
    }
}
