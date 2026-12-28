package com.streamvessel.be.integration;

import static com.streamvessel.be.TestHosts.APP_STREAMVESSEL_TEST;
import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;

import io.restassured.response.Response;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.web.util.UriComponentsBuilder;

/**
 * The Google/GitHub registrations set no explicit {@code redirect-uri}, so Spring expands the
 * {@code CommonOAuth2Provider} default — {@code {baseUrl}/login/oauth2/code/{registrationId}} —
 * from the incoming request. So the callback follows whichever domain the user arrived on, which
 * is what lets ONE deployment serve two domains at the same time. Nothing may pin the
 * redirect_uri to a single absolute host.
 *
 * The URLs asserted here have the shape registered in the Google Cloud Console / GitHub OAuth
 * app — {@code /be} included, since the context path is part of {@code {baseUrl}}.
 *
 * Both header shapes are covered, because either can carry the public host past the ingress:
 * {@code Host} (what the platform preserves) and {@code X-Forwarded-Host}. The Tomcat
 * {@code RemoteIpValve} — configured by {@code server.tomcat.remoteip.*}, restated in the e2e
 * profile — resolves both, plus the scheme from {@code X-Forwarded-Proto}. Dropping that config
 * would pin the redirect_uri to the container's own host and break login on both domains.
 *
 * Extends {@link AbstractPostgresIT} directly: no S3/MiniStack/login needed, and the authorize
 * request is never followed to the provider — only the Location it generates is inspected.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles({"flyway-it", "e2e"})
class OAuth2RedirectUriE2ETest extends AbstractPostgresIT {

    @LocalServerPort
    private int port;

    @Test
    void authorize_fromTheNewAppDomain_callsBackToTheNewAppDomain() {
        assertThat(redirectUriFor(Map.of("Host", APP_STREAMVESSEL_TEST, "X-Forwarded-Proto", "https")))
                .isEqualTo(HTTPS_APP_STREAMVESSEL_TEST + "/be/login/oauth2/code/google");
    }

    @Test
    void authorize_fromTheLegacyDomain_stillCallsBackToTheLegacyDomain() {
        assertThat(redirectUriFor(Map.of("Host", "streamvessel.test", "X-Forwarded-Proto", "https")))
                .isEqualTo("https://streamvessel.test/be/login/oauth2/code/google");
    }

    /** The callback also survives an ingress that forwards the host instead of preserving it. */
    @Test
    void authorize_whenTheHostArrivesOnlyAsForwardedHeader_stillCallsBackToThatDomain() {
        assertThat(redirectUriFor(Map.of("X-Forwarded-Host", APP_STREAMVESSEL_TEST, "X-Forwarded-Proto", "https")))
                .isEqualTo(HTTPS_APP_STREAMVESSEL_TEST + "/be/login/oauth2/code/google");
    }

    /**
     * Drives GET /be/oauth2/authorization/google as the ingress would, and pulls the redirect_uri
     * Spring put on the authorization request it bounced the browser to.
     */
    private String redirectUriFor(Map<String, String> headers) {
        Response response = given().port(port)
                .basePath("/be")
                .headers(headers)
                .redirects()
                .follow(false)
                .when()
                .get("/oauth2/authorization/google")
                .then()
                .statusCode(302)
                .extract()
                .response();

        String location = response.getHeader("Location");
        assertThat(location)
                .as("authorize request should bounce to the provider")
                .isNotNull();

        String redirectUri = UriComponentsBuilder.fromUriString(location)
                .build()
                .getQueryParams()
                .getFirst("redirect_uri");
        assertThat(redirectUri)
                .as("authorization request should carry a redirect_uri")
                .isNotNull();

        return URLDecoder.decode(redirectUri, StandardCharsets.UTF_8);
    }
}
