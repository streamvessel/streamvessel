package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.is;
import static org.hamcrest.Matchers.startsWith;

import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.Sha256;
import io.restassured.filter.cookie.CookieFilter;
import io.restassured.http.ContentType;
import io.restassured.response.Response;
import java.util.List;
import java.util.Map;
import no.nav.security.mock.oauth2.MockOAuth2Server;
import no.nav.security.mock.oauth2.token.DefaultOAuth2TokenCallback;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.web.util.UriComponentsBuilder;

/**
 * The whole packaged-client sign-in over a real socket: our authorization URL, the provider, the
 * callback, the redirect to chromiumapp.org, and the exchange of the code it carries for a bearer
 * token. The one leg not covered is Chrome intercepting that final redirect, which is the
 * extension's side of the contract.
 *
 * This tier is also the only one that runs against the {@code /be} context path, and the
 * authorization endpoint is reached through the real filter chain rather than MockMvc.
 */
class ClientOAuthLoginE2ETest extends AbstractS3E2ETest {

    private static final String ISSUER = "default";
    /** Must equal the google client-id configured in the flyway-it and server test profiles. */
    private static final String CLIENT_ID = "test";

    private static final String LOGIN_EMAIL = "packaged-client@test.com";
    /** app.front-end.app-path in the flyway-it profile. */
    private static final String FRONT_END_APP_PATH = "/#/app/";
    /** Matches app.chrome-extension.ids in application-e2e.properties. */
    private static final String CALLBACK = "https://e2e-callback-extension.chromiumapp.org/";

    private static final String VERIFIER = "a-verifier-long-enough-to-look-like-the-real-thing";

    static MockOAuth2Server mockOAuth2Server;

    @BeforeAll
    static void startMock() throws Exception {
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
        // Same wiring as GoogleLoginE2ETest: OIDC discovery so the id_token's `iss` validates, and
        // explicit scopes because overriding provider.* stops the CommonOAuth2Provider merge.
        registry.add(
                "spring.security.oauth2.client.provider.google.issuer-uri",
                () -> mockOAuth2Server.issuerUrl(ISSUER).toString());
        registry.add("spring.security.oauth2.client.provider.google.user-name-attribute", () -> "email");
        registry.add("spring.security.oauth2.client.registration.google.scope", () -> "openid,email,profile");
        registry.add(
                "spring.security.oauth2.client.registration.google.authorization-grant-type",
                () -> "authorization_code");
        registry.add(
                "spring.security.oauth2.client.registration.google.redirect-uri",
                () -> "{baseUrl}/login/oauth2/code/{registrationId}");
    }

    @BeforeEach
    void enqueueTokenWithEmail() {
        mockOAuth2Server.enqueueCallback(new DefaultOAuth2TokenCallback(
                ISSUER,
                "packaged-subject",
                "JWT",
                List.of(CLIENT_ID),
                Map.of("email", LOGIN_EMAIL, "email_verified", true, "given_name", "Packaged", "family_name", "Client"),
                3600L));
    }

    private static String challenge() {
        return Base64Url.encode(Sha256.bytes(VERIFIER));
    }

    /** Drives authorization, the provider and the callback, and returns the callback's response. */
    private Response completePackagedLogin(String callback, String challenge) {
        return completePackagedLogin(new CookieFilter(), callback, challenge);
    }

    /** The same, on a caller-supplied cookie jar, so the browser's state can be examined after. */
    private Response completePackagedLogin(CookieFilter cookies, String callback, String challenge) {
        var start = given().filter(cookies).redirects().follow(false).queryParam("client_callback", callback);
        if (challenge != null) {
            start = start.queryParam("code_challenge", challenge);
        }
        Response begin = start.when().get("/oauth2/authorization/google");
        assertThat(begin.statusCode())
                .as("authorization should redirect to the provider. Body: " + begin.asString())
                .isEqualTo(302);

        // urlEncodingEnabled(false): Spring already percent-encoded this URL, and re-encoding it
        // turns %20 into %2520 and the mock cannot parse the scope.
        Response authorize = given().urlEncodingEnabled(false)
                .redirects()
                .follow(false)
                .when()
                .get(begin.header("Location"));
        assertThat(authorize.statusCode())
                .as("the provider should redirect back to our callback. Location: " + authorize.header("Location"))
                .isEqualTo(302);

        // basePath already prepends /be, so strip scheme+host+/be back to a path. The same cookie
        // jar carries JSESSIONID, which is how Spring finds the saved authorization request.
        String callbackPath = authorize.header("Location").replaceFirst("^https?://[^/]+/be", "");
        return given().filter(cookies)
                .urlEncodingEnabled(false)
                .redirects()
                .follow(false)
                .when()
                .get(callbackPath);
    }

    private static String codeFrom(Response callback) {
        String location = callback.header("Location");
        assertThat(location).as("callback Location").startsWith(CALLBACK);
        String code = UriComponentsBuilder.fromUriString(location)
                .build()
                .getQueryParams()
                .getFirst("code");
        assertThat(code).as("code parameter on the callback redirect").isNotBlank();
        return code;
    }

    private static Response exchange(String code, String verifier) {
        return given().contentType(ContentType.JSON)
                .body(Map.of("code", code, "codeVerifier", verifier))
                .when()
                .post("/auth/token/exchange");
    }

    @Test
    void aCompletedOAuthLoginIsHandedBackAsACodeThatBuysABearerToken() {
        Response callback = completePackagedLogin(CALLBACK, challenge());

        assertThat(callback.statusCode()).isEqualTo(302);
        // A failed packaged login also 302s, with an error in place of the code, so assert the target rather than the
        // status.
        assertThat(callback.header("Location")).startsWith(CALLBACK);

        Response exchanged = exchange(codeFrom(callback), VERIFIER);
        exchanged.then().statusCode(200).body("token", startsWith("svcs_")).body("user.email", is(LOGIN_EMAIL));
        // The point of the whole flow: a bearer, not a session. Asserted on the header rather than
        // the parsed cookie, which is absent whether or not the endpoint sets one.
        assertThat(exchanged.headers().getValues("Set-Cookie"))
                .as("the exchange must establish nothing in the browser")
                .noneSatisfy(header -> assertThat(header).contains("JSESSIONID"));

        String token = exchanged.jsonPath().getString("token");
        given().header("Authorization", "Bearer " + token)
                .when()
                .get("/auth")
                .then()
                .statusCode(200)
                .body("status", is(true));

        assertThat(userRepository.findFirstByEmailIgnoreCaseOrderByIdAsc(LOGIN_EMAIL))
                .as("the provider login should have registered the user")
                .isPresent();
    }

    /**
     * The auth window borrows the browser's cookie jar, so a flow that started anonymously would
     * otherwise leave that browser signed in to the web app — a login the user never asked for.
     * Only this tier sees it: MockHttpSession models invalidate() but not the session migration
     * Spring actually performs here.
     */
    @Test
    void aFlowThatStartedAnonymouslyLeavesTheBrowserSignedOut() {
        CookieFilter browser = new CookieFilter();

        Response callback = completePackagedLogin(browser, CALLBACK, challenge());
        assertThat(callback.header("Location")).startsWith(CALLBACK);

        // GET /auth rather than an /api/** route: this asks only whether the browser is signed in,
        // where /api/** also resolves a user row and would answer 401 for that reason instead.
        given().filter(browser).when().get("/auth").then().statusCode(200).body("status", is(false));
    }

    /**
     * The counterpart, and the reason the rule is a comparison rather than an unconditional
     * invalidate: this session is the web app's, and signing the user out of the tab they were
     * working in is not an acceptable price for signing in to the extension.
     */
    @Test
    void aWebSessionAlreadySignedInAsTheSamePersonSurvives() {
        Session web = login(LOGIN_EMAIL);
        given().filter(web.cookies()).when().get("/auth").then().statusCode(200).body("status", is(true));

        Response callback = completePackagedLogin(web.cookies(), CALLBACK, challenge());
        assertThat(callback.header("Location")).startsWith(CALLBACK);

        given().filter(web.cookies()).when().get("/auth").then().statusCode(200).body("status", is(true));
    }

    @Test
    void aCodeCannotBeSpentTwice() {
        String code = codeFrom(completePackagedLogin(CALLBACK, challenge()));

        exchange(code, VERIFIER).then().statusCode(200);
        exchange(code, VERIFIER).then().statusCode(401);
    }

    @Test
    void aCodeIsWorthlessWithoutTheVerifierTheFlowStartedWith() {
        String code = codeFrom(completePackagedLogin(CALLBACK, challenge()));

        exchange(code, "not-the-verifier-this-flow-started-with").then().statusCode(401);
        // And the failed attempt spent it, so the real verifier is too late.
        exchange(code, VERIFIER).then().statusCode(401);
    }

    /**
     * The refusal is at authorization time, before any provider round trip — so nobody
     * authenticates only to find the result has nowhere to go.
     */
    @Test
    void anUnallowlistedCallbackNeverStartsAFlow() {
        given().redirects()
                .follow(false)
                .queryParam("client_callback", "https://e2e-callback-extension.chromiumapp.org.evil.com/")
                .queryParam("code_challenge", challenge())
                .when()
                .get("/oauth2/authorization/google")
                .then()
                .statusCode(404);
    }

    @Test
    void aFlowWithNoChallengeNeverStarts() {
        given().redirects()
                .follow(false)
                .queryParam("client_callback", CALLBACK)
                .when()
                .get("/oauth2/authorization/google")
                .then()
                .statusCode(404);
    }

    /** The web login must be exactly as it was: no callback parameter, no new behaviour. */
    @Test
    void anOrdinaryWebLoginStillLandsOnTheFrontEnd() {
        CookieFilter cookies = new CookieFilter();

        Response begin =
                given().filter(cookies).redirects().follow(false).when().get("/oauth2/authorization/google");
        Response authorize = given().urlEncodingEnabled(false)
                .redirects()
                .follow(false)
                .when()
                .get(begin.header("Location"));
        String callbackPath = authorize.header("Location").replaceFirst("^https?://[^/]+/be", "");
        Response callback = given().filter(cookies)
                .urlEncodingEnabled(false)
                .redirects()
                .follow(false)
                .when()
                .get(callbackPath);

        assertThat(callback.statusCode()).isEqualTo(302);
        assertThat(callback.header("Location")).endsWith(FRONT_END_APP_PATH);
    }
}
