package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.security.DiscardingAuthorizedClientRepository;
import com.streamvessel.be.security.LoggingLoginFailureHandler;
import io.restassured.filter.cookie.CookieFilter;
import io.restassured.response.Response;
import java.util.List;
import java.util.Map;
import no.nav.security.mock.oauth2.MockOAuth2Server;
import no.nav.security.mock.oauth2.token.DefaultOAuth2TokenCallback;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.client.web.OAuth2AuthorizedClientRepository;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/**
 * Real Google OAuth2 / OIDC authorization-code login over the socket, driven against a
 * mock OIDC provider ({@code no.nav.security:mock-oauth2-server}).
 *
 * <p>Flow exercised end to end:
 * <pre>
 *   GET /oauth2/authorization/google
 *     -> 302 to the mock authorize endpoint (interactiveLogin=false -> auto-consents)
 *     -> 302 back to /be/login/oauth2/code/google?code=...&amp;state=...
 *     -> Spring exchanges the code at the mock token endpoint, validates the OIDC
 *        id_token (carrying an `email` claim) via the mock JWKS, and runs
 *        {@link com.streamvessel.be.security.UserRegistrationAuthenticationSuccessHandler}
 *        -> {@link com.streamvessel.be.service.AuthService#processOAuth2Login} which
 *        registers the Google user.
 * </pre>
 *
 * <p>Then asserts the {@code users} row was created and the established session can call a
 * protected endpoint.
 *
 * <p><b>Audience note:</b> both the {@code flyway-it} and {@code server} test profiles set
 * {@code spring.security.oauth2.client.registration.google.client-id=test} (kept identical so
 * which one wins precedence doesn't matter), so the id_token audience emitted by the mock MUST be
 * {@code "test"} for Spring's OIDC id_token validation (audience == client-id) to pass.
 */
class GoogleLoginE2ETest extends AbstractS3E2ETest {

    /** Default issuer id exposed by the mock server. */
    private static final String ISSUER = "default";
    /** Must equal the google client-id configured in the flyway-it and server test profiles. */
    private static final String CLIENT_ID = "test";

    private static final String LOGIN_EMAIL = "googleuser@test.com";
    /** app.front-end.app-path in the flyway-it profile; the success handler redirects here. */
    private static final String FRONT_END_APP_PATH = "/#/app/";

    static MockOAuth2Server mockOAuth2Server;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private OAuth2AuthorizedClientRepository authorizedClientRepository;

    @BeforeAll
    static void startMock() throws Exception {
        // Default OAuth2Config has interactiveLogin=false, so the authorize endpoint
        // auto-redirects with code+state instead of rendering the HTML login form.
        mockOAuth2Server = new MockOAuth2Server();
        mockOAuth2Server.start();
    }

    @AfterAll
    static void stopMock() {
        if (mockOAuth2Server != null) {
            mockOAuth2Server.shutdown();
        }
    }

    @DynamicPropertySource
    static void oauthProperties(DynamicPropertyRegistry registry) {
        // Use OIDC discovery (issuer-uri) rather than individual endpoint overrides. Spring
        // fetches the mock's /.well-known/openid-configuration at context startup and derives
        // the authorization/token/jwks/userinfo endpoints from it. Critically, this also makes
        // the OidcIdTokenValidator expect `iss` == this issuer-uri — which equals the mock's
        // issuer and the `iss` the mock stamps on the id_token, so id_token validation passes.
        // (With manual endpoint overrides and no issuer-uri, the validator rejected the token:
        //  "The ID Token contains invalid claims: {iss=...}".)
        registry.add(
                "spring.security.oauth2.client.provider.google.issuer-uri",
                () -> mockOAuth2Server.issuerUrl(ISSUER).toString());
        registry.add("spring.security.oauth2.client.provider.google.user-name-attribute", () -> "email");

        // Declare scopes on the registration explicitly. Overriding provider.* stops Spring
        // from merging the CommonOAuth2Provider.GOOGLE template, so without this the authorize
        // request carries no scope and the mock rejects it ("missing scope parameter").
        // `openid` makes Spring run the OIDC flow (id_token validated via JWKS).
        registry.add("spring.security.oauth2.client.registration.google.scope", () -> "openid,email,profile");
        registry.add(
                "spring.security.oauth2.client.registration.google.authorization-grant-type",
                () -> "authorization_code");
        registry.add(
                "spring.security.oauth2.client.registration.google.redirect-uri",
                () -> "{baseUrl}/login/oauth2/code/{registrationId}");
    }

    private static void enqueueToken(boolean emailVerified) {
        // DefaultOAuth2TokenCallback(issuerId, subject, typeHeader, audience, claims, expiry)
        // -- confirmed against mock-oauth2-server 2.1.10. The audience MUST equal the
        // google client-id ("test") for Spring's OIDC audience validation to pass.
        mockOAuth2Server.enqueueCallback(new DefaultOAuth2TokenCallback(
                ISSUER,
                "test-subject",
                "JWT",
                List.of(CLIENT_ID),
                Map.of(
                        "email",
                        LOGIN_EMAIL,
                        "email_verified",
                        emailVerified,
                        "given_name",
                        "Google",
                        "family_name",
                        "User"),
                3600L));
    }

    @Test
    void googleLogin_registersUser_andEstablishesSession() {
        enqueueToken(true);
        // The SAME cookie jar must be used for the initial authorization request and the
        // final callback: Spring stores the OAuth2AuthorizationRequest (state + PKCE/nonce)
        // in the HTTP session keyed by JSESSIONID.
        CookieFilter cookies = new CookieFilter();

        // 1) Kick off the login -> 302 to the mock authorize endpoint.
        Response start =
                given().filter(cookies).redirects().follow(false).when().get("/oauth2/authorization/google");
        assertThat(start.statusCode())
                .as("initial /oauth2/authorization/google should redirect to the mock authorize endpoint")
                .isEqualTo(302);
        String authorizeUrl = start.header("Location");
        assertThat(authorizeUrl).as("authorize Location").isNotBlank();

        // 2) Hit the mock authorize endpoint (no app cookies) -> 302 back to our callback
        //    with code + state (interactiveLogin=false auto-consents). The authorize URL is
        //    absolute and already percent-encoded by Spring (e.g. scope=openid%20email%20profile),
        //    so urlEncodingEnabled(false) makes RestAssured send it verbatim — otherwise it
        //    double-encodes (%20 -> %2520) and the mock cannot parse the scope.
        Response authorize = given().urlEncodingEnabled(false)
                .redirects()
                .follow(false)
                .when()
                .get(authorizeUrl);
        assertThat(authorize.statusCode())
                .as("mock authorize endpoint should redirect back to the app callback. Location was: "
                        + authorize.header("Location") + ", body: " + authorize.asString())
                .isEqualTo(302);
        String callbackUrl = authorize.header("Location");
        assertThat(callbackUrl).as("callback Location").isNotBlank();

        // 3) Follow the callback on the app. RestAssured.basePath already prepends /be, so
        //    strip scheme+host+/be to a path. urlEncodingEnabled(false) keeps the already
        //    percent-encoded `state` (e.g. ...%3D) verbatim — otherwise it would be
        //    double-encoded and Spring's saved-authorization-request state check fails.
        //    The SAME cookie jar carries JSESSIONID so Spring finds the saved request.
        //    Spring then exchanges the code, validates the id_token via JWKS, runs the
        //    success handler (registers the user) and redirects to the front-end app path.
        String callbackPath = callbackUrl.replaceFirst("^https?://[^/]+/be", "");
        Response callback = given().filter(cookies)
                .urlEncodingEnabled(false)
                .redirects()
                .follow(false)
                .when()
                .get(callbackPath);
        assertThat(callback.statusCode())
                .as("callback should succeed and redirect (success handler -> front-end). " + "Location: "
                        + callback.header("Location") + ", body: " + callback.asString())
                .isEqualTo(302);
        // A FAILED OIDC login also 302s (to /login?error=sign_in_failed), so assert the success target
        // (front-end app path) to fail loudly here rather than later on the null-user check.
        assertThat(callback.header("Location"))
                .as("successful login should redirect to the front-end app path, not the sign-in error page")
                .endsWith(FRONT_END_APP_PATH);

        // 4) The Google user must have been registered.
        assertThat(userRepository.findFirstByEmailIgnoreCaseOrderByIdAsc(LOGIN_EMAIL))
                .as("Google login should have registered a user row for " + LOGIN_EMAIL)
                .isPresent();

        // 5) The authenticated session can call a protected endpoint.
        given().filter(cookies).when().get("/api/s3/connections").then().statusCode(200);
    }

    /** Neither in the session, nor in the in-memory store Spring falls back to. */
    @Test
    void googleLogin_keepsNoneOfGooglesTokens() {
        jdbcTemplate.update("DELETE FROM spring_session");
        enqueueToken(true);

        Response callback = completeLogin(new CookieFilter(), null);

        assertThat(callback.header("Location")).endsWith(FRONT_END_APP_PATH);
        assertThat(jdbcTemplate.queryForList("SELECT attribute_name FROM spring_session_attributes", String.class))
                .isNotEmpty()
                .noneMatch(name -> name.contains("AUTHORIZED_CLIENT"));
        assertThat(authorizedClientRepository).isInstanceOf(DiscardingAuthorizedClientRepository.class);
    }

    @Test
    void login_withOffSiteRedirectUri_refusesToBounceUserOffSite() {
        enqueueToken(true);
        // The open-redirect attack: hand the victim a login link pointing at us, but
        // with an attacker-chosen landing page. They authenticate for real, on our domain — and
        // must still not be handed to evil.example afterwards.
        Response callback = completeLogin(new CookieFilter(), "https://evil.example/");

        assertThat(callback.statusCode()).isEqualTo(302);
        assertThat(callback.header("Location"))
                .as("an attacker-supplied redirect_uri must never send an authenticated user off-site")
                .doesNotContain("evil.example")
                .endsWith(FRONT_END_APP_PATH);
    }

    @Test
    void login_withSameOriginRedirectUri_honoursIt() {
        enqueueToken(true);
        // The feature the redirect_uri param exists for still works: a same-origin path is kept.
        Response callback = completeLogin(new CookieFilter(), "/dashboard");

        assertThat(callback.statusCode()).isEqualTo(302);
        assertThat(callback.header("Location")).endsWith("/dashboard");
    }

    @Test
    void googleLogin_withUnverifiedEmail_isRefused_andRegistersNoOne() {
        enqueueToken(false);
        CookieFilter cookies = new CookieFilter();

        Response callback = completeLogin(cookies, null);

        assertThat(callback.header("Location")).endsWith(LoggingLoginFailureHandler.TARGET);
        assertThat(userRepository.findFirstByEmailIgnoreCaseOrderByIdAsc(LOGIN_EMAIL))
                .isEmpty();
        given().filter(cookies).when().get("/api/s3/connections").then().statusCode(401);
    }

    /**
     * Drives the full authorization-code flow (app -> mock authorize -> app callback) and returns
     * the callback response, whose {@code Location} is what the success handler decided on.
     */
    private Response completeLogin(CookieFilter cookies, String redirectUri) {
        var start = given().filter(cookies).redirects().follow(false);
        if (redirectUri != null) {
            start = start.queryParam("redirect_uri", redirectUri);
        }
        Response begin = start.when().get("/oauth2/authorization/google");
        assertThat(begin.statusCode())
                .as("login should redirect to the mock authorize endpoint")
                .isEqualTo(302);

        Response authorize = given().urlEncodingEnabled(false)
                .redirects()
                .follow(false)
                .when()
                .get(begin.header("Location"));
        assertThat(authorize.statusCode())
                .as("mock authorize should redirect back to the callback")
                .isEqualTo(302);

        String callbackPath = authorize.header("Location").replaceFirst("^https?://[^/]+/be", "");
        return given().filter(cookies)
                .urlEncodingEnabled(false)
                .redirects()
                .follow(false)
                .when()
                .get(callbackPath);
    }
}
