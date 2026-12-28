package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.LoggingLoginFailureHandler;
import com.sun.net.httpserver.HttpServer;
import io.restassured.filter.cookie.CookieFilter;
import io.restassured.response.Response;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import no.nav.security.mock.oauth2.MockOAuth2Server;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/**
 * Real GitHub OAuth2 authorization-code login over the socket, driven against a mock
 * provider ({@code no.nav.security:mock-oauth2-server}).
 *
 * Unlike Google, GitHub is plain OAuth2 — no OIDC, no id_token. The provider endpoints
 * are therefore overridden individually (never via {@code issuer-uri}, which would flip
 * Spring into the OIDC flow): Spring exchanges the code at the mock token endpoint and
 * then loads the user from a stub of GitHub's /user and /user/emails, which the mock
 * provider does not serve.
 *
 * The flow then runs
 * {@link com.streamvessel.be.security.UserRegistrationAuthenticationSuccessHandler}
 * -> {@link com.streamvessel.be.service.AuthService#processOAuth2Login}, which registers
 * the GitHub user by splitting the single {@code name} attribute into first/last name.
 */
class GithubLoginE2ETest extends AbstractS3E2ETest {

    /** Default issuer id exposed by the mock server. */
    private static final String ISSUER = "default";

    private static final String LOGIN_EMAIL = "githubuser@test.com";
    /** app.front-end.app-path in the flyway-it profile; the success handler redirects here. */
    private static final String FRONT_END_APP_PATH = "/#/app/";

    static MockOAuth2Server mockOAuth2Server;
    static HttpServer githubApi;
    static volatile String emailsJson;

    @BeforeAll
    static void startMock() throws IOException {
        // Default OAuth2Config has interactiveLogin=false, so the authorize endpoint
        // auto-redirects with code+state instead of rendering the HTML login form.
        mockOAuth2Server = new MockOAuth2Server();
        mockOAuth2Server.start();

        githubApi = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        githubApi.createContext("/user", exchange -> {
            String body = exchange.getRequestURI().getPath().endsWith("/emails")
                    ? emailsJson
                    : "{\"id\":\"12345\",\"login\":\"githubuser\",\"name\":\"GitHub User\",\"email\":\"" + LOGIN_EMAIL
                            + "\"}";
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        githubApi.start();
    }

    @AfterAll
    static void stopMock() {
        if (mockOAuth2Server != null) {
            mockOAuth2Server.shutdown();
        }
        if (githubApi != null) {
            githubApi.stop(0);
        }
    }

    @DynamicPropertySource
    static void oauthProperties(DynamicPropertyRegistry registry) {
        registry.add(
                "spring.security.oauth2.client.provider.github.authorization-uri",
                () -> mockOAuth2Server.authorizationEndpointUrl(ISSUER).toString());
        registry.add(
                "spring.security.oauth2.client.provider.github.token-uri",
                () -> mockOAuth2Server.tokenEndpointUrl(ISSUER).toString());
        registry.add(
                "spring.security.oauth2.client.provider.github.user-info-uri",
                () -> "http://" + githubApi.getAddress().getHostString() + ":"
                        + githubApi.getAddress().getPort() + "/user");
        registry.add("spring.security.oauth2.client.provider.github.user-name-attribute", () -> "id");

        // No scope set here: the registration keeps CommonOAuth2Provider.GITHUB's read:user (no
        // `openid`, so Spring stays on the non-OIDC flow, matching real GitHub), and user:email comes
        // from CustomOAuth2AuthorizationRequestResolver, as in production.
        registry.add(
                "spring.security.oauth2.client.registration.github.authorization-grant-type",
                () -> "authorization_code");
        registry.add(
                "spring.security.oauth2.client.registration.github.redirect-uri",
                () -> "{baseUrl}/login/oauth2/code/{registrationId}");
    }

    @BeforeEach
    void verifiedEmail() {
        emailsJson = "[{\"email\":\"" + LOGIN_EMAIL + "\",\"primary\":true,\"verified\":true}]";
    }

    @Test
    void githubLogin_registersUser_andEstablishesSession() {
        // The SAME cookie jar must be used for the initial authorization request and the
        // final callback: Spring stores the OAuth2AuthorizationRequest in the HTTP session.
        CookieFilter cookies = new CookieFilter();

        Response callback = completeLogin(cookies);

        // A FAILED login also 302s (to /login?error=sign_in_failed), so assert the success target.
        assertThat(callback.header("Location"))
                .as("successful login should redirect to the front-end app path, not the sign-in error page")
                .endsWith(FRONT_END_APP_PATH);

        // The GitHub user must have been registered, with `name` split into first/last.
        User user = userRepository
                .findFirstByEmailIgnoreCaseOrderByIdAsc(LOGIN_EMAIL)
                .orElse(null);
        assertThat(user)
                .as("GitHub login should have registered a user row for " + LOGIN_EMAIL)
                .isNotNull();
        assertThat(user.getFirstName()).isEqualTo("GitHub");
        assertThat(user.getLastName()).isEqualTo("User");

        given().filter(cookies).when().get("/api/s3/connections").then().statusCode(200);
    }

    @Test
    void githubLogin_withUnverifiedEmail_isRefused_andRegistersNoOne() {
        emailsJson = "[{\"email\":\"" + LOGIN_EMAIL + "\",\"primary\":true,\"verified\":false}]";
        CookieFilter cookies = new CookieFilter();

        Response callback = completeLogin(cookies);

        assertThat(callback.header("Location")).endsWith(LoggingLoginFailureHandler.TARGET);
        assertThat(userRepository.findFirstByEmailIgnoreCaseOrderByIdAsc(LOGIN_EMAIL))
                .isEmpty();
        given().filter(cookies).when().get("/api/s3/connections").then().statusCode(401);
    }

    /**
     * Drives app -> mock authorize -> app callback and returns the callback response, whose
     * {@code Location} is what the success or failure handler decided on.
     */
    private Response completeLogin(CookieFilter cookies) {
        Response start =
                given().filter(cookies).redirects().follow(false).when().get("/oauth2/authorization/github");
        assertThat(start.statusCode())
                .as("initial /oauth2/authorization/github should redirect to the mock authorize endpoint")
                .isEqualTo(302);
        assertThat(start.header("Location"))
                .as("the GitHub authorize redirect asks for user:email, which /user/emails needs")
                .contains("user:email");

        // The mock's authorize endpoint is OIDC-strict (Nimbus rejects a request whose scope
        // lacks `openid`), so `openid` is appended to THIS request only. Spring's saved
        // authorization request still carries the GitHub scopes, so the app stays on the
        // non-OIDC flow. urlEncodingEnabled(false) keeps Spring's percent-encoding verbatim
        // (see GoogleLoginE2ETest for the double-encoding trap).
        String authorizeUrl = start.header("Location").replaceFirst("([?&]scope=[^&]*)", "$1%20openid");
        Response authorize = given().urlEncodingEnabled(false)
                .redirects()
                .follow(false)
                .when()
                .get(authorizeUrl);
        assertThat(authorize.statusCode())
                .as("mock authorize endpoint should redirect back to the app callback. Location was: "
                        + authorize.header("Location") + ", body: " + authorize.asString())
                .isEqualTo(302);

        String callbackPath = authorize.header("Location").replaceFirst("^https?://[^/]+/be", "");
        Response callback = given().filter(cookies)
                .urlEncodingEnabled(false)
                .redirects()
                .follow(false)
                .when()
                .get(callbackPath);
        assertThat(callback.statusCode())
                .as("callback should redirect. Location: " + callback.header("Location") + ", body: "
                        + callback.asString())
                .isEqualTo(302);
        return callback;
    }
}
