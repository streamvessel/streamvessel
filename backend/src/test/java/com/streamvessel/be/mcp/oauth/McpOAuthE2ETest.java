package com.streamvessel.be.mcp.oauth;

import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static com.streamvessel.be.mcp.oauth.OAuthTestSupport.challengeOf;
import static com.streamvessel.be.mcp.oauth.OAuthTestSupport.query;
import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.integration.AbstractMcpToolE2ETest;
import com.streamvessel.be.mcp.token.McpScope;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import io.restassured.http.ContentType;
import io.restassured.path.json.JsonPath;
import io.restassured.response.Response;
import java.net.URI;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.web.util.UriComponentsBuilder;

/**
 * The connection flow over a real socket under the production context path. The unit tier
 * (McpOAuthFlowTest) has no /be, so this is the only place that checks the URLs the discovery
 * documents advertise are ones a client can actually follow, and that the sign-in redirect hands
 * back a path the web app can return to.
 */
class McpOAuthE2ETest extends AbstractMcpToolE2ETest {

    private static final String CALLBACK = "https://claude.ai/api/mcp/auth_callback";
    /** The host of app.mcp.public-url in the test properties. */
    private static final String MCP_HOST = "mcp.streamvessel.test";
    /** What the ingress adds to a request it routes from that host. */
    private static final Map<String, String> VIA_MCP_HOST =
            Map.of("X-Forwarded-Host", MCP_HOST, "X-Forwarded-Proto", "https");

    @Test
    void aClientFollowsTheDocumentsFromA401ToAToolCall() throws Exception {
        String base = "http://localhost:" + mcpPort + "/be";

        // 1. The 401 names the metadata, and the URL it names serves it.
        String challenge =
                given().when().post("/mcp").then().statusCode(401).extract().header(HttpHeaders.WWW_AUTHENTICATE);
        String metadataUrl = challenge.replaceFirst("^Bearer resource_metadata=\"([^\"]+)\".*$", "$1");
        assertThat(metadataUrl).isEqualTo(base + "/.well-known/oauth-protected-resource/mcp");
        // Fully qualified, so RestAssured uses it as given rather than under its base path.
        JsonPath resource =
                given().when().get(metadataUrl).then().statusCode(200).extract().jsonPath();
        assertThat(resource.getString("resource")).isEqualTo(base + "/mcp");
        assertThat(resource.getList("authorization_servers", String.class)).containsExactly(base);
        // Whatever follows the well-known prefix, the resource is still this deployment's /mcp.
        assertThat(given().when()
                        .get("/.well-known/oauth-protected-resource/files")
                        .then()
                        .statusCode(200)
                        .extract()
                        .jsonPath()
                        .getString("resource"))
                .isEqualTo(base + "/mcp");

        // 2. The issuer it names serves its metadata at the context-relative path, and every
        //    endpoint in it carries the context path.
        JsonPath server = given().when()
                .get("/.well-known/oauth-authorization-server")
                .then()
                .statusCode(200)
                .extract()
                .jsonPath();
        assertThat(server.getString("issuer")).isEqualTo(base);
        assertThat(server.getString("authorization_endpoint")).isEqualTo(base + "/oauth/authorize");
        assertThat(server.getString("token_endpoint")).isEqualTo(base + "/oauth/token");
        assertThat(server.getString("registration_endpoint")).isEqualTo(base + "/oauth/register");

        // 3. Registration.
        String clientId = given().contentType(ContentType.JSON)
                .body(Map.of(
                        "client_name",
                        "Claude",
                        "redirect_uris",
                        List.of(CALLBACK),
                        "token_endpoint_auth_method",
                        "none",
                        "grant_types",
                        List.of("authorization_code", "refresh_token")))
                .when()
                .post("/oauth/register")
                .then()
                .statusCode(201)
                .extract()
                .path("client_id");

        // 4. Signed out, authorize sends the browser to the web app with a path back that
        //    includes the context path.
        String verifier = UUID.randomUUID() + "-" + UUID.randomUUID();
        String authorizeQuery = UriComponentsBuilder.newInstance()
                .queryParam("response_type", "code")
                .queryParam("client_id", clientId)
                .queryParam("redirect_uri", CALLBACK)
                .queryParam("scope", "mcp:read mcp:write mcp:full")
                .queryParam("state", "client-state")
                .queryParam("code_challenge", challengeOf(verifier))
                .queryParam("code_challenge_method", "S256")
                .queryParam("resource", base + "/mcp")
                .encode()
                .build()
                .getQuery();
        Response signedOut = given().redirects()
                .follow(false)
                .urlEncodingEnabled(false)
                .when()
                .get("/oauth/authorize?" + authorizeQuery);
        assertThat(signedOut.statusCode()).isEqualTo(302);
        URI signIn = URI.create(signedOut.header(HttpHeaders.LOCATION));
        assertThat(signIn.getPath()).isEqualTo("/mcp/connect");
        String back = query(signIn).get("continue");
        assertThat(back).startsWith("/be/oauth/authorize?");

        // 5. Signed in, the same request reaches the consent page, by way of the bounce from the
        //    framework's context-relative consent URL to the web app's page at the host's root.
        seedUser("oauth-e2e@example.com");
        Session session = login("oauth-e2e@example.com");
        Response toConsent = given().filter(session.cookies())
                .redirects()
                .follow(false)
                .urlEncodingEnabled(false)
                .when()
                .get("http://localhost:" + mcpPort + back);
        assertThat(toConsent.statusCode()).isEqualTo(302);
        URI bounce = URI.create(toConsent.header(HttpHeaders.LOCATION));
        assertThat(bounce.getPath()).isEqualTo("/be/oauth/consent");
        Response bounced = given().redirects()
                .follow(false)
                .urlEncodingEnabled(false)
                .when()
                .get(bounce.toString());
        assertThat(bounced.statusCode()).isEqualTo(302);
        URI consentPage = URI.create(bounced.header(HttpHeaders.LOCATION));
        assertThat(consentPage.getPath()).isEqualTo("/mcp/connect");
        String state = query(consentPage).get("state");

        // 6. Consent, then the code goes to the client's callback.
        Response approved = given().filter(session.cookies())
                .redirects()
                .follow(false)
                .contentType(ContentType.URLENC)
                .formParam("client_id", clientId)
                .formParam("state", state)
                .formParam("scope", "mcp:read")
                .when()
                .post("/oauth/authorize");
        assertThat(approved.statusCode()).isEqualTo(302);
        URI callback = URI.create(approved.header(HttpHeaders.LOCATION));
        assertThat(callback.toString()).startsWith(CALLBACK);
        // RFC 9207: the issuer with the context path, exactly as the metadata names it.
        assertThat(query(callback).get("iss")).isEqualTo(base);
        String code = query(callback).get("code");

        // 7. The exchange, form-encoded as Claude sends it.
        JsonPath tokens = given().contentType(ContentType.URLENC)
                .formParam("grant_type", "authorization_code")
                .formParam("code", code)
                .formParam("redirect_uri", CALLBACK)
                .formParam("client_id", clientId)
                .formParam("code_verifier", verifier)
                .when()
                .post("/oauth/token")
                .then()
                .statusCode(200)
                .extract()
                .jsonPath();
        String accessToken = tokens.getString("access_token");
        assertThat(accessToken).startsWith("svmcpa_");
        assertThat(tokens.getString("scope")).isEqualTo("mcp:read");

        // 8. A real tool call on the access token.
        try (McpSyncClient client = connect(accessToken)) {
            client.initialize();
            McpSchema.CallToolResult listed = client.callTool(McpSchema.CallToolRequest.builder("list_connections")
                    .arguments(Map.of())
                    .build());
            assertThat(listed.isError()).isNotEqualTo(Boolean.TRUE);
        }

        // 9. And a refresh.
        String refreshed = given().contentType(ContentType.URLENC)
                .formParam("grant_type", "refresh_token")
                .formParam("refresh_token", tokens.getString("refresh_token"))
                .formParam("client_id", clientId)
                .when()
                .post("/oauth/token")
                .then()
                .statusCode(200)
                .extract()
                .path("access_token");
        assertThat(refreshed).startsWith("svmcpa_").isNotEqualTo(accessToken);
    }

    /**
     * A redirect URI on no allowlist, over the socket: the refusal names it and hands back a retry
     * the web app will follow (under /be, which the unit tier cannot see), and once the user trusts
     * the URI that retry reaches consent.
     */
    @Test
    void anUntrustedRedirectIsRefusedThenTrustedAndRetried() {
        String unlisted = "https://my-agent.example/oauth/callback";
        String clientId = given().contentType(ContentType.JSON)
                .body(Map.of(
                        "client_name",
                        "Agent",
                        "redirect_uris",
                        List.of(unlisted),
                        "token_endpoint_auth_method",
                        "none"))
                .when()
                .post("/oauth/register")
                .then()
                .statusCode(201)
                .extract()
                .path("client_id");
        String authorizeQuery = UriComponentsBuilder.newInstance()
                .queryParam("response_type", "code")
                .queryParam("client_id", clientId)
                .queryParam("redirect_uri", unlisted)
                .queryParam("scope", "mcp:read")
                .queryParam("state", "client-state")
                .queryParam("code_challenge", challengeOf(UUID.randomUUID() + "-" + UUID.randomUUID()))
                .queryParam("code_challenge_method", "S256")
                .encode()
                .build()
                .getQuery();
        seedUser("oauth-e2e-trusted@example.com");
        Session session = login("oauth-e2e-trusted@example.com");

        Response refused = given().filter(session.cookies())
                .redirects()
                .follow(false)
                .urlEncodingEnabled(false)
                .when()
                .get("/oauth/authorize?" + authorizeQuery);
        assertThat(refused.statusCode()).isEqualTo(302);
        URI page = URI.create(refused.header(HttpHeaders.LOCATION));
        assertThat(page.getPath()).isEqualTo("/mcp/connect");
        assertThat(query(page).get("untrusted_redirect_uri")).isEqualTo(unlisted);
        String retry = query(page).get("retry");
        // The prefix the web app's safeContinue requires before it follows the value.
        assertThat(retry).startsWith("/be/oauth/authorize?");

        as(session)
                .contentType(ContentType.JSON)
                .body(Map.of("uri", unlisted))
                .when()
                .post("/api/mcp/oauth/trusted-redirect-uris")
                .then()
                .statusCode(200);
        Response retried = given().filter(session.cookies())
                .redirects()
                .follow(false)
                .urlEncodingEnabled(false)
                .when()
                .get("http://localhost:" + mcpPort + retry);
        assertThat(retried.statusCode()).isEqualTo(302);
        assertThat(URI.create(retried.header(HttpHeaders.LOCATION)).getPath()).isEqualTo("/be/oauth/consent");
    }

    /**
     * The dedicated host as the ingress delivers it: the bare origin rewritten to /be/mcp, the host
     * and scheme in forwarded headers that the RemoteIpValve resolves. The 401 and the document it
     * names must give the configured URL, not the rewritten path, and name the web app's
     * authorization server; and a token works there.
     */
    @Test
    void theDedicatedHostNamesItselfAndTheWebAppsAuthorizationServer() {
        String challenge = given().headers(VIA_MCP_HOST)
                .when()
                .post("/mcp")
                .then()
                .statusCode(401)
                .extract()
                .header(HttpHeaders.WWW_AUTHENTICATE);
        assertThat(challenge)
                .isEqualTo(
                        "Bearer resource_metadata=\"https://" + MCP_HOST + "/.well-known/oauth-protected-resource\"");

        // What the ingress forwards that URL as.
        JsonPath resource = given().headers(VIA_MCP_HOST)
                .when()
                .get("/.well-known/oauth-protected-resource")
                .then()
                .statusCode(200)
                .extract()
                .jsonPath();
        assertThat(resource.getString("resource")).isEqualTo("https://" + MCP_HOST);
        // app.front-end.base-url plus the production context path.
        assertThat(resource.getList("authorization_servers", String.class))
                .containsExactly(HTTPS_APP_STREAMVESSEL_TEST + "/be");

        String token = mint(seedUser("dedicated-host-e2e@example.com"), McpScope.READ);
        try (McpSyncClient client = connect(token, VIA_MCP_HOST)) {
            client.initialize();
            jsonOf(client.callTool(McpSchema.CallToolRequest.builder("list_connections")
                    .arguments(Map.of())
                    .build()));
        }
    }
}
