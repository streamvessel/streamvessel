package com.streamvessel.be.mcp.transport;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.integration.AbstractS3E2ETest;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenService;
import com.streamvessel.be.mcp.token.MintedToken;
import io.restassured.response.Response;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;

/**
 * Drives McpSecurityConfig over a real socket, deliberately staying above the wire protocol: the
 * 401 entry point and its WWW-Authenticate challenge, statelessness, and — the property that
 * matters most — that the stateless /mcp chain and the session-based /api/** chain grant nothing on
 * each other's credentials. Tool calls and the async boundary belong to McpServerBootE2ETest.
 *
 * <p>Extends {@link AbstractS3E2ETest} for its session helpers and its context configuration: an
 * identical annotation set lets Spring's context cache hand back the one the S3 e2e classes already
 * booted rather than starting a third.
 */
class McpSecurityChainE2ETest extends AbstractS3E2ETest {

    @Autowired
    private McpTokenService mcpTokenService;

    /** A bare POST /mcp carrying a bearer token — the shape every acceptance case here asserts on. */
    private Response postWith(String plaintextToken) {
        return given().header(HttpHeaders.AUTHORIZATION, "Bearer " + plaintextToken)
                .when()
                .post("/mcp");
    }

    @Test
    void anonymousPostToMcpIs401WithABearerChallenge() {
        given().when().post("/mcp").then().statusCode(401).header(HttpHeaders.WWW_AUTHENTICATE, bearerChallenge(""));
    }

    @Test
    void anonymousGetToMcpIs401WithABearerChallenge() {
        given().when().get("/mcp").then().statusCode(401).header(HttpHeaders.WWW_AUTHENTICATE, bearerChallenge(""));
    }

    @Test
    void anonymousRequestToMcpCreatesNoSession() {
        Response response = given().when().post("/mcp");

        response.then().statusCode(401);
        // STATELESS: nothing on this chain may mint a session, so no Set-Cookie: JSESSIONID.
        assertThat(response.getDetailedCookies().hasCookieWithName("JSESSIONID"))
                .isFalse();
    }

    @Test
    void aMalformedOrUnknownBearerTokenIs401WithoutServerError() {
        // Well-formed prefix, wrong secret: exercises McpTokenService.verify's normal miss path.
        given().header(HttpHeaders.AUTHORIZATION, "Bearer svmcp_not-a-real-token")
                .when()
                .post("/mcp")
                .then()
                .statusCode(401);

        // Not shaped like a token at all: proves verify()'s hashing doesn't throw on garbage input.
        given().header(HttpHeaders.AUTHORIZATION, "Bearer not-even-shaped-like-a-token!!!")
                .when()
                .post("/mcp")
                .then()
                .statusCode(401);
    }

    @Test
    void aValidMcpTokenIsAcceptedByTheMcpChain() {
        Long userId = seedUser("mcp-chain@example.com");
        MintedToken minted = mcpTokenService.mint(userId, "t", McpScope.READ.filePermissions(), null);

        Response response = given().header(HttpHeaders.AUTHORIZATION, "Bearer " + minted.plaintext())
                .when()
                .post("/mcp");

        // Not 401 proves the token authenticated: with no Accept: text/event-stream header the
        // transport itself rejects the request (400), which is a handler response rather than a
        // security one — and is what makes the malformed-token 401 above a real signal.
        assertThat(response.statusCode()).isNotEqualTo(401).isLessThan(500);
    }

    /** The same token is driven before and after the revoke, so the 401 cannot be a token that
     *  never worked in the first place. */
    @Test
    void revokingATokenStopsItAtTheChainThatWasJustAcceptingIt() {
        Long userId = seedUser("mcp-revoked@example.com");
        MintedToken minted = mcpTokenService.mint(userId, "t", McpScope.READ.filePermissions(), null);

        assertThat(postWith(minted.plaintext()).statusCode())
                .as("positive control: the same token is accepted before it is revoked")
                .isNotEqualTo(401)
                .isLessThan(500);

        assertThat(mcpTokenService.revoke(userId, minted.token().getId())).isTrue();

        given().header(HttpHeaders.AUTHORIZATION, "Bearer " + minted.plaintext())
                .when()
                .post("/mcp")
                .then()
                .statusCode(401)
                .header(HttpHeaders.WWW_AUTHENTICATE, bearerChallenge(", error=\"invalid_token\""));
    }

    /** Expiry is evaluated per request; the unexpired sibling is what makes the 401 mean expiry. */
    @Test
    void anExpiredTokenIsRejectedWhileAnUnexpiredOneIsNot() {
        Long userId = seedUser("mcp-expired@example.com");
        String expired = mcpTokenService
                .mint(
                        userId,
                        "past",
                        McpScope.READ.filePermissions(),
                        Instant.now().minus(1, ChronoUnit.MINUTES))
                .plaintext();
        String live = mcpTokenService
                .mint(
                        userId,
                        "future",
                        McpScope.READ.filePermissions(),
                        Instant.now().plus(1, ChronoUnit.HOURS))
                .plaintext();

        given().header(HttpHeaders.AUTHORIZATION, "Bearer " + expired)
                .when()
                .post("/mcp")
                .then()
                .statusCode(401)
                .header(HttpHeaders.WWW_AUTHENTICATE, bearerChallenge(", error=\"invalid_token\""));

        assertThat(postWith(live).statusCode())
                .as("positive control: an identical token with a future expiry is accepted")
                .isNotEqualTo(401)
                .isLessThan(500);
    }

    /** Anonymous, the same GET is the 401 above: the refusal runs after authorization. */
    @Test
    void anAuthenticatedGetToMcpIsAnsweredAsNoListeningStream() {
        Long userId = seedUser("mcp-get-chain@example.com");
        MintedToken minted = mcpTokenService.mint(userId, "t", McpScope.READ.filePermissions(), null);

        given().header(HttpHeaders.AUTHORIZATION, "Bearer " + minted.plaintext())
                .when()
                .get("/mcp")
                .then()
                .statusCode(405)
                .header(HttpHeaders.ALLOW, McpListeningStreamRefusalFilter.ALLOWED_METHODS);
    }

    @Test
    void theRootsNoticeIsAccepted202OnlyOnceAuthenticated() {
        String notice = "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/roots/list_changed\"}";
        Long userId = seedUser("mcp-roots-chain@example.com");
        MintedToken minted = mcpTokenService.mint(userId, "t", McpScope.READ.filePermissions(), null);

        given().contentType("application/json")
                .body(notice)
                .when()
                .post("/mcp")
                .then()
                .statusCode(401);
        given().header(HttpHeaders.AUTHORIZATION, "Bearer " + minted.plaintext())
                .contentType("application/json")
                .body(notice)
                .when()
                .post("/mcp")
                .then()
                .statusCode(202);
    }

    @Test
    void aValidMcpBearerTokenGrantsNothingOnApi() {
        Long userId = seedUser("mcp-isolation@example.com");
        MintedToken minted = mcpTokenService.mint(userId, "t", McpScope.FULL.filePermissions(), null);

        given().header(HttpHeaders.AUTHORIZATION, "Bearer " + minted.plaintext())
                .when()
                .get("/api/mcp/tokens")
                .then()
                .statusCode(401);
    }

    @Test
    void aLoggedInSessionIsRejectedOnMcpButStillWorksOnApi() {
        seedUser("session-isolation@example.com");
        Session session = login("session-isolation@example.com");

        // Cross-chain isolation: the session that authenticates /api/** grants nothing on /mcp.
        as(session).when().post("/mcp").then().statusCode(401);

        // Positive control: the same session succeeds on /api/**, so the /mcp rejection above is
        // credential isolation and not a blanket 401.
        as(session).when().get("/api/mcp/tokens").then().statusCode(200);
    }
}
