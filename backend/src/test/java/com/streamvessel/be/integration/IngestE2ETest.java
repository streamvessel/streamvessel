package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.is;
import static org.hamcrest.Matchers.startsWith;

import io.restassured.http.ContentType;
import io.restassured.path.json.JsonPath;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.HexFormat;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * The agent's whole path over a real socket under the /be context path: create the agent from a web
 * session, trade its credentials for a token, ask for an upload, PUT the bytes straight to the
 * bucket. The unit tier runs without the context path, so it cannot tell a matcher that works in
 * production from one that never fires there — this is the tier that can.
 */
class IngestE2ETest extends AbstractS3E2ETest {

    private static final String BUCKET = "ingest-e2e";
    private static final HttpClient HTTP = HttpClient.newHttpClient();

    @Test
    void createTokenUploadPutAndTheObjectIsInTheAgentFolder() throws Exception {
        freshBucket(BUCKET);
        Long userId = seedUser("ingest-owner@example.com");
        UUID connectionId = seedConnection(userId, "logs");
        Session session = login("ingest-owner@example.com");

        JsonPath created = as(session)
                .contentType(ContentType.JSON)
                .body(Map.of("connectionId", connectionId, "bucket", BUCKET, "prefix", "agents", "name", "web"))
                .when()
                .post("/api/ingest/agents")
                .then()
                .statusCode(200)
                .body("clientId", startsWith("sva_"))
                .body("clientSecret", startsWith("svas_"))
                .extract()
                .jsonPath();
        String agentId = created.getString("agent.id");

        // No session, no CSRF token: the agent is a server holding only its client credentials.
        String token = given().auth()
                .preemptive()
                .basic(created.getString("clientId"), created.getString("clientSecret"))
                .contentType(ContentType.URLENC)
                .formParam("grant_type", "client_credentials")
                .when()
                .post("/ingest/oauth/token")
                .then()
                .statusCode(200)
                .body("token_type", is("Bearer"))
                .body("expires_in", is(900))
                .extract()
                .path("access_token");

        byte[] body = "{\"msg\":\"hello from the agent\"}\n".getBytes(StandardCharsets.UTF_8);
        JsonPath upload = given().header("Authorization", "Bearer " + token)
                .contentType(ContentType.JSON)
                .body(Map.of(
                        "instance", "web-1",
                        "startTs", Instant.now().minusSeconds(60).toString(),
                        "endTs", Instant.now().toString(),
                        "sha256",
                                HexFormat.of()
                                        .formatHex(MessageDigest.getInstance("SHA-256")
                                                .digest(body))))
                .when()
                .post("/ingest/uploads")
                .then()
                .statusCode(200)
                .body("key", startsWith("agents/" + agentId + "/web-1/"))
                .extract()
                .jsonPath();

        HttpRequest.Builder put = HttpRequest.newBuilder(URI.create(upload.getString("url")));
        Map<String, String> headers = upload.getMap("headers");
        headers.forEach(put::header);
        HttpResponse<String> stored = HTTP.send(
                put.PUT(HttpRequest.BodyPublishers.ofByteArray(body)).build(), HttpResponse.BodyHandlers.ofString());

        assertThat(stored.statusCode()).as(stored.body()).isEqualTo(200);
        assertThat(readObject(BUCKET, upload.getString("key"))).isEqualTo(body);
    }

    /** Under /be, a bad bearer gets the ingest chain's JSON, not the catch-all's login redirect. */
    @Test
    void aBadBearerIsAJson401AndTheTokenRouteNeedsNoCsrf() {
        given().header("Authorization", "Bearer svla_not-a-real-token")
                .contentType(ContentType.JSON)
                .body("{}")
                .redirects()
                .follow(false)
                .when()
                .post("/ingest/uploads")
                .then()
                .statusCode(401)
                .body("error", is("invalid_token"));

        given().contentType(ContentType.URLENC)
                .formParam("grant_type", "client_credentials")
                .formParam("client_id", "sva_unknown")
                .formParam("client_secret", "svas_unknown")
                .when()
                .post("/ingest/oauth/token")
                .then()
                .statusCode(401)
                .body("error", is("invalid_client"));
    }
}
