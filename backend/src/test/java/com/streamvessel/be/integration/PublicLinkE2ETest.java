package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.containsInAnyOrder;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.nullValue;

import com.streamvessel.be.publiclink.PublicLinkRepository;
import io.restassured.http.ContentType;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import software.amazon.awssdk.core.sync.RequestBody;

/**
 * Public links over a real socket: an owner publishes, and a visitor with no session and no CSRF
 * token reads through the link, and only through it.
 */
class PublicLinkE2ETest extends AbstractS3E2ETest {

    private static final String EMAIL = "public-owner@test.com";
    private static final String BUCKET = "public-link-bucket";

    @Autowired
    private PublicLinkRepository publicLinkRepository;

    private UUID connectionId;
    private Session session;

    @BeforeEach
    void seed() {
        publicLinkRepository.deleteAll();
        freshBucket(BUCKET);
        connectionId = seedConnection(seedUser(EMAIL), "public");
        session = login(EMAIL);
        put("shared/a.txt", "alpha");
        put("shared/sub/b.txt", "beta");
        put("shared-not/secret.txt", "secret");
        put("report.txt", "report");
    }

    private void put(String key, String content) {
        adminS3().putObject(b -> b.bucket(BUCKET).key(key), RequestBody.fromString(content));
    }

    private String publish(String key, boolean folder, String password) {
        return as(session)
                .contentType(ContentType.JSON)
                .body(Map.of(
                        "connectionId", connectionId.toString(),
                        "bucket", BUCKET,
                        "key", key,
                        "folder", folder,
                        "password", password == null ? "" : password))
                .when()
                .post("/api/public-links")
                .then()
                .statusCode(201)
                .extract()
                .path("token");
    }

    private static String fetch(String url) throws Exception {
        HttpResponse<String> response = HttpClient.newHttpClient()
                .send(HttpRequest.newBuilder(URI.create(url)).build(), HttpResponse.BodyHandlers.ofString());
        assertThat(response.statusCode()).isEqualTo(200);
        return response.body();
    }

    @Test
    void aVisitorBrowsesASharedFolderAndReadsAFileInIt() throws Exception {
        String token = publish("shared", true, null);

        given().when()
                .get("/public/links/{token}", token)
                .then()
                .statusCode(200)
                .body("name", equalTo("shared"))
                .body("folder", equalTo(true))
                .body("passwordRequired", equalTo(false));
        given().queryParam("path", "")
                .when()
                .get("/public/links/{token}/list", token)
                .then()
                .statusCode(200)
                .body("items.path", containsInAnyOrder("a.txt", "sub/"));
        given().queryParam("path", "sub/")
                .when()
                .get("/public/links/{token}/list", token)
                .then()
                .statusCode(200)
                .body("items.path", contains("sub/b.txt"));

        String url = given().queryParam("path", "sub/b.txt")
                .when()
                .get("/public/links/{token}/file", token)
                .then()
                .statusCode(200)
                .extract()
                .path("url");
        assertThat(fetch(url)).isEqualTo("beta");
    }

    /** No dot segment climbs out, and a sibling whose name starts with the folder's is not inside it. */
    @Test
    void aVisitorCannotLeaveTheSharedFolder() {
        String token = publish("shared/", true, null);

        given().queryParam("path", "../shared-not/secret.txt")
                .when()
                .get("/public/links/{token}/file", token)
                .then()
                .statusCode(400);
        given().queryParam("path", "sub/../../shared-not/")
                .when()
                .get("/public/links/{token}/list", token)
                .then()
                .statusCode(400);
        given().queryParam("path", "-not/")
                .when()
                .get("/public/links/{token}/list", token)
                .then()
                .statusCode(200)
                .body("items", org.hamcrest.Matchers.empty());
    }

    @Test
    void aFileLinkServesThatFileAndNothingElse() throws Exception {
        String token = publish("report.txt", false, null);

        given().when()
                .get("/public/links/{token}", token)
                .then()
                .statusCode(200)
                .body("name", equalTo("report.txt"))
                .body("size", equalTo(6));
        String url = given().when()
                .get("/public/links/{token}/file", token)
                .then()
                .statusCode(200)
                .extract()
                .path("url");
        assertThat(fetch(url)).isEqualTo("report");
        given().queryParam("path", "shared/a.txt")
                .when()
                .get("/public/links/{token}/file", token)
                .then()
                .statusCode(404);
    }

    @Test
    void aPasswordIsAskedBeforeAnythingIsShownAndTheUnlockNeedsNoCsrfToken() {
        String token = publish("report.txt", false, "hunter22");

        given().when()
                .get("/public/links/{token}", token)
                .then()
                .statusCode(200)
                .body("passwordRequired", equalTo(true))
                .body("name", nullValue());
        given().when()
                .get("/public/links/{token}/file", token)
                .then()
                .statusCode(401)
                .body("error", equalTo("password_required"));
        given().contentType(ContentType.JSON)
                .body(Map.of("password", "wrong"))
                .when()
                .post("/public/links/{token}/unlock", token)
                .then()
                .statusCode(401)
                .body("error", equalTo("wrong_password"));

        String grant = given().contentType(ContentType.JSON)
                .body(Map.of("password", "hunter22"))
                .when()
                .post("/public/links/{token}/unlock", token)
                .then()
                .statusCode(200)
                .extract()
                .path("grant");
        given().header("X-Link-Grant", grant)
                .when()
                .get("/public/links/{token}/file", token)
                .then()
                .statusCode(200);
    }

    @Test
    void aRevokedLinkIsGoneAndAnotherUserCannotRevokeIt() {
        String token = publish("report.txt", false, null);
        String id = as(session)
                .when()
                .get("/api/public-links")
                .then()
                .statusCode(200)
                .extract()
                .path("[0].id");

        seedUser("someone-else@test.com");
        as(login("someone-else@test.com"))
                .when()
                .delete("/api/public-links/{id}", id)
                .then()
                .statusCode(404);
        as(session).when().delete("/api/public-links/{id}", id).then().statusCode(204);

        given().when()
                .get("/public/links/{token}", token)
                .then()
                .statusCode(404)
                .body("error", equalTo("not_found"));
    }

    @Test
    void onlyTheOwnerOfAConnectionMayPublishFromIt() {
        seedUser("stranger@test.com");
        as(login("stranger@test.com"))
                .contentType(ContentType.JSON)
                .body(Map.of(
                        "connectionId",
                        connectionId.toString(),
                        "bucket",
                        BUCKET,
                        "key",
                        "report.txt",
                        "folder",
                        false))
                .when()
                .post("/api/public-links")
                .then()
                .statusCode(404);
        given().contentType(ContentType.JSON)
                .body(Map.of(
                        "connectionId",
                        connectionId.toString(),
                        "bucket",
                        BUCKET,
                        "key",
                        "report.txt",
                        "folder",
                        false))
                .when()
                .post("/api/public-links")
                .then()
                .statusCode(org.hamcrest.Matchers.oneOf(401, 403));
    }

    // ---- adding a link to a visitor's account ----

    private static final String VISITOR = "public-visitor@test.com";

    private Session visitor() {
        seedUser(VISITOR);
        return login(VISITOR);
    }

    private io.restassured.response.ValidatableResponse addLink(Session session, String token) {
        return as(session)
                .contentType(ContentType.JSON)
                .body(Map.of("token", token))
                .when()
                .post("/api/public-links/added")
                .then();
    }

    @Test
    void anAddedLinkIsASharedConnectionScopedToTheFolderThatReadsAndListsLikeOne() {
        String token = publish("shared", true, null);
        Session visitor = visitor();

        addLink(visitor, token)
                .statusCode(200)
                .body("connectionId", equalTo(connectionId.toString()))
                .body("keyPrefix", equalTo("shared/"));

        as(visitor)
                .queryParam("include", "shared")
                .when()
                .get("/api/s3/connections")
                .then()
                .statusCode(200)
                .body("find { it.connectionId == '%s' }.owned".formatted(connectionId), equalTo(false))
                .body("find { it.connectionId == '%s' }.permission".formatted(connectionId), equalTo("READ"))
                .body(
                        "find { it.connectionId == '%s' }.scopes[0].viaPublicLink".formatted(connectionId),
                        equalTo(true));

        // A recursive listing is what search walks; it stays inside the shared folder.
        as(visitor)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("path", "shared")
                .queryParam("mode", "all")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.key", org.hamcrest.Matchers.hasItems("shared/a.txt", "shared/sub/b.txt"));
        as(visitor)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("key", "shared-not/secret.txt")
                .when()
                .get("/api/s3/object/content")
                .then()
                .statusCode(org.hamcrest.Matchers.not(200));
        // Read-only: no write reaches the owner's bucket.
        as(visitor)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("key", "shared/a.txt")
                .when()
                .delete("/api/s3/object")
                .then()
                .statusCode(org.hamcrest.Matchers.not(200));
        assertThat(objectExists(BUCKET, "shared/a.txt")).isTrue();
    }

    @Test
    void revokingTheLinkEndsEveryShareItMade() {
        String token = publish("shared", true, null);
        Session visitor = visitor();
        addLink(visitor, token).statusCode(200);
        String id = as(session).when().get("/api/public-links").then().extract().path("[0].id");
        as(session).when().get("/api/public-links").then().body("[0].addedCount", equalTo(1));

        as(session).when().delete("/api/public-links/{id}", id).then().statusCode(204);

        as(visitor)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("path", "shared")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(404);
    }

    @Test
    void aFileLinkCannotBeAdded() {
        String token = publish("report.txt", false, null);

        addLink(visitor(), token).statusCode(409).body("error", equalTo("file_link"));
    }

    @Test
    void addingNeedsAnAccount() {
        String token = publish("shared", true, null);

        given().contentType(ContentType.JSON)
                .body(Map.of("token", token))
                .when()
                .post("/api/public-links/added")
                .then()
                .statusCode(org.hamcrest.Matchers.oneOf(401, 403));
    }
}
