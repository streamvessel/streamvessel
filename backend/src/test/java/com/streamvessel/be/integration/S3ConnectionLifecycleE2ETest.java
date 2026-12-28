package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsInAnyOrder;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.hasKey;
import static org.hamcrest.Matchers.matchesPattern;
import static org.hamcrest.Matchers.not;

import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import io.restassured.http.ContentType;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;

class S3ConnectionLifecycleE2ETest extends AbstractS3E2ETest {

    private static final String EMAIL = "lifecycle@test.com";

    @Autowired
    private EncryptorService encryptorService;

    private Long userId;
    private Session session;

    @BeforeEach
    void seed() {
        userId = seedUser(EMAIL);
        session = login(EMAIL);
    }

    private static String connectionJson(String name) {
        return """
                {
                  "accessKey": "AKIAEXAMPLE",
                  "secretKey": "super-secret-key-value",
                  "serviceEndpoint": "https://s3.example.com",
                  "connectionName": "%s",
                  "corsAllowed": false
                }
                """.formatted(name);
    }

    private UUID createConnection(String name) {
        return UUID.fromString(as(session)
                .contentType(ContentType.JSON)
                .body(connectionJson(name))
                .when()
                .post("/api/s3/connections")
                .then()
                .statusCode(200)
                .extract()
                .jsonPath()
                .getString("connection.connectionId"));
    }

    /**
     * Without the id in the response a client that has just created a connection can only find it
     * by re-listing and matching on name, which is ambiguous the moment two share one.
     */
    @Test
    void create_returnsTheCreatedConnectionWithItsId() {
        UUID id = createConnection("primary");

        assertThat(s3ConnectionRepository.findAllByUserId(userId))
                .extracting(S3ConnectionEntity::getId)
                .containsExactly(id);
        as(session)
                .when()
                .get("/api/s3/connections/" + id)
                .then()
                .statusCode(200)
                .body("connectionName", equalTo("primary"));
    }

    @Test
    void create_thenListReturnsConnection() {
        createConnection("primary");
        as(session)
                .when()
                .get("/api/s3/connections")
                .then()
                .statusCode(200)
                .body("size()", equalTo(1))
                .body("[0].connectionName", equalTo("primary"));
    }

    @Test
    void getById_masksSecretAndEchoesAccessKey() {
        UUID id = createConnection("primary");
        as(session)
                .when()
                .get("/api/s3/connections/" + id)
                .then()
                .statusCode(200)
                .body("accessKey", equalTo("AKIAEXAMPLE"))
                .body("secretKey", matchesPattern("\\*+"))
                .body("serviceEndpoint", equalTo("https://s3.example.com"));
    }

    @Test
    void update_changesConnectionName() {
        UUID id = createConnection("primary");
        as(session)
                .contentType(ContentType.JSON)
                .body(connectionJson("renamed"))
                .when()
                .put("/api/s3/connections/" + id)
                .then()
                .statusCode(200);
        as(session)
                .when()
                .get("/api/s3/connections/" + id)
                .then()
                .body("connectionName", equalTo("renamed"))
                .body("serviceEndpoint", equalTo("https://s3.example.com"));
    }

    @Test
    void update_withoutSecretKey_preservesStoredSecret() {
        UUID id = createConnection("primary");
        S3ConnectionEntity before =
                s3ConnectionRepository.findAllByUserId(userId).get(0);

        String noSecret = """
                {
                  "accessKey": "AKIAEXAMPLE",
                  "serviceEndpoint": "https://s3.example.com",
                  "connectionName": "primary",
                  "corsAllowed": false
                }
                """;
        as(session)
                .contentType(ContentType.JSON)
                .body(noSecret)
                .when()
                .put("/api/s3/connections/" + id)
                .then()
                .statusCode(200);

        S3ConnectionEntity after =
                s3ConnectionRepository.findAllByUserId(userId).get(0);
        assertThat(after.getSecretKey()).isEqualTo(before.getSecretKey());
        assertThat(after.getSalt()).isEqualTo(before.getSalt());
    }

    @Test
    void update_withSecretKey_rotatesStoredSecret() {
        UUID id = createConnection("primary");
        S3ConnectionEntity before =
                s3ConnectionRepository.findAllByUserId(userId).get(0);

        String newSecret = """
                {
                  "accessKey": "AKIAEXAMPLE",
                  "secretKey": "a-different-secret",
                  "serviceEndpoint": "https://s3.example.com",
                  "connectionName": "primary",
                  "corsAllowed": false
                }
                """;
        as(session)
                .contentType(ContentType.JSON)
                .body(newSecret)
                .when()
                .put("/api/s3/connections/" + id)
                .then()
                .statusCode(200);

        S3ConnectionEntity after =
                s3ConnectionRepository.findAllByUserId(userId).get(0);
        assertThat(after.getSalt()).isNotEqualTo(before.getSalt());
        assertThat(encryptorService.decrypt(after.getSecretKey(), after.getSalt()))
                .isEqualTo("a-different-secret");
    }

    @Test
    void delete_removesConnection() {
        UUID id = createConnection("primary");
        as(session).when().delete("/api/s3/connections/" + id).then().statusCode(200);
        assertThat(s3ConnectionRepository.findAllByUserId(userId)).isEmpty();
    }

    @Test
    void create_persistsEncryptedSecret_thatDecryptsBack() {
        createConnection("enc");
        S3ConnectionEntity stored =
                s3ConnectionRepository.findAllByUserId(userId).get(0);
        assertThat(stored.getSecretKey()).isNotEqualTo("super-secret-key-value");
        assertThat(encryptorService.decrypt(stored.getSecretKey(), stored.getSalt()))
                .isEqualTo("super-secret-key-value");
    }

    @Test
    void create_withMissingRequiredField_returns400() {
        String invalid = """
                {
                  "accessKey": "AKIAEXAMPLE",
                  "secretKey": "x",
                  "serviceEndpoint": "https://s3.example.com",
                  "corsAllowed": false
                }
                """;
        as(session)
                .contentType(ContentType.JSON)
                .body(invalid)
                .when()
                .post("/api/s3/connections")
                .then()
                .statusCode(400);
    }

    private String scopedConnectionJson(String name, String bucketPath) {
        return """
                {
                  "accessKey": "AKIAEXAMPLE",
                  "secretKey": "super-secret-key-value",
                  "serviceEndpoint": "https://s3.example.com",
                  "connectionName": "%s",
                  "bucketPath": "%s",
                  "corsAllowed": false
                }
                """.formatted(name, bucketPath);
    }

    /** The web app renders this back as the connection's {@code s3://} subtitle and its explorer root. */
    @Test
    void create_withBucketPath_roundTripsItNormalised() {
        as(session)
                .contentType(ContentType.JSON)
                .body(scopedConnectionJson("scoped", "s3://mybucket/team"))
                .when()
                .post("/api/s3/connections")
                .then()
                .statusCode(200);
        UUID id = s3ConnectionRepository.findAllByUserId(userId).get(0).getId();

        as(session)
                .when()
                .get("/api/s3/connections/" + id)
                .then()
                .statusCode(200)
                .body("bucketPath", equalTo("mybucket/team/"));
    }

    @Test
    void update_changesBucketPath() {
        UUID id = createConnection("primary");

        as(session)
                .contentType(ContentType.JSON)
                .body(scopedConnectionJson("primary", "mybucket/other/"))
                .when()
                .put("/api/s3/connections/" + id)
                .then()
                .statusCode(200);

        as(session).when().get("/api/s3/connections/" + id).then().body("bucketPath", equalTo("mybucket/other/"));
    }

    /** A connection that predates the column, and one saved without a scope, must look identical. */
    @Test
    void create_withoutBucketPath_leavesItAbsent() {
        UUID id = createConnection("primary");

        as(session).when().get("/api/s3/connections/" + id).then().body("$", not(hasKey("bucketPath")));
        assertThat(s3ConnectionRepository.findAllByUserId(userId).get(0).getBucketPath())
                .isNull();
    }

    /** The bucket picker must answer from the stored scope: the credentials may have no ListBuckets. */
    @Test
    void bucketsOfAScopedConnection_answerFromTheScopeWithoutCallingS3() {
        as(session)
                .contentType(ContentType.JSON)
                .body(scopedConnectionJson("scoped", "mybucket/team/"))
                .when()
                .post("/api/s3/connections")
                .then()
                .statusCode(200);
        UUID id = s3ConnectionRepository.findAllByUserId(userId).get(0).getId();

        as(session)
                .when()
                .get("/api/s3/connections/" + id + "/buckets")
                .then()
                .statusCode(200)
                .body("size()", equalTo(1))
                .body("[0]", equalTo("mybucket"));
    }

    @Test
    void create_withCorsAllowedButNoOrigin_persistsCorsAllowedFalse() {
        // corsAllowed=true but no Origin header: CORS cannot be configured, so the
        // persisted flag must not claim it was (otherwise the connection lies).
        String json = """
                {
                  "accessKey": "AKIAEXAMPLE",
                  "secretKey": "super-secret-key-value",
                  "serviceEndpoint": "https://s3.example.com",
                  "connectionName": "cors-no-origin",
                  "corsAllowed": true
                }
                """;
        as(session)
                .contentType(ContentType.JSON)
                .body(json)
                .when()
                .post("/api/s3/connections")
                .then()
                .statusCode(200);

        assertThat(s3ConnectionRepository.findAllByUserId(userId).get(0).isCorsAllowed())
                .isFalse();
    }

    private static final String GITHUB_CONNECTION = """
            {
              "connector": "github",
              "connectionName": "my-repos",
              "account": "octocat"
            }
            """;

    private UUID createGithubConnection() {
        return UUID.fromString(as(session)
                .contentType(ContentType.JSON)
                .body(GITHUB_CONNECTION)
                .when()
                .post("/api/s3/connections")
                .then()
                .statusCode(200)
                .extract()
                .jsonPath()
                .getString("connection.connectionId"));
    }

    /** Absent on the request and present on every response: an older client sends no connector and
     *  a newer one must not have to guess what a missing field meant. */
    @Test
    void everyConnectionCarriesItsConnectorOnTheWire() {
        UUID id = createConnection("primary");

        as(session).when().get("/api/s3/connections/" + id).then().body("connector", equalTo("s3"));
        as(session).when().get("/api/s3/connections").then().body("[0].connector", equalTo("s3"));
    }

    /**
     * What the issue asks for: an S3 row and a GitHub row side by side in one response. The GitHub
     * one carries no credentials at all, and is inert until a later change brokers a token for it.
     */
    @Test
    void aGithubConnectionIsCreatedWithNoCredentialsAndListsBesideAnS3One() {
        createConnection("primary");

        as(session)
                .contentType(ContentType.JSON)
                .body(GITHUB_CONNECTION)
                .when()
                .post("/api/s3/connections")
                .then()
                .statusCode(200)
                .body("connection.connector", equalTo("github"))
                .body("connection.account", equalTo("octocat"));

        as(session)
                .when()
                .get("/api/s3/connections")
                .then()
                .statusCode(200)
                .body("size()", equalTo(2))
                .body("connector", containsInAnyOrder("s3", "github"));
        assertThat(s3ConnectionRepository.findAllByUserId(userId))
                .filteredOn(connection -> connection.getConnector() == Connector.GITHUB)
                .singleElement()
                .satisfies(connection -> {
                    assertThat(connection.getAccessKey()).isNull();
                    assertThat(connection.getSecretKey()).isNull();
                    assertThat(connection.getServiceEndpoint()).isNull();
                });
    }

    @Test
    void anS3ConnectionWithoutAnAccessKeyIsStillRefused() {
        String noAccessKey = """
                {
                  "serviceEndpoint": "https://s3.example.com",
                  "connectionName": "primary"
                }
                """;
        as(session)
                .contentType(ContentType.JSON)
                .body(noAccessKey)
                .when()
                .post("/api/s3/connections")
                .then()
                .statusCode(400);
    }

    @Test
    void aGithubConnectionWithoutAnAccountIsRefused() {
        String noAccount = """
                {
                  "connector": "github",
                  "connectionName": "my-repos"
                }
                """;
        as(session)
                .contentType(ContentType.JSON)
                .body(noAccount)
                .when()
                .post("/api/s3/connections")
                .then()
                .statusCode(400);
    }

    /** The update path writes the credential fields unconditionally, so it refuses the row rather
     *  than guarding field by field. */
    @Test
    void updatingAGithubConnectionIsRefused() {
        UUID id = createGithubConnection();

        as(session)
                .contentType(ContentType.JSON)
                .body(GITHUB_CONNECTION)
                .when()
                .put("/api/s3/connections/" + id)
                .then()
                .statusCode(400);
    }

    /** Listing its buckets reaches the credential chokepoint, which refuses before any client is
     *  built — a 400, never the 409 that means a stored secret will not decrypt. */
    @Test
    void listingTheBucketsOfAGithubConnectionIsRefusedAsABadRequest() {
        UUID id = createGithubConnection();

        as(session).when().get("/api/s3/connections/" + id + "/buckets").then().statusCode(400);
    }

    /**
     * CORS is a bucket setting and reaches the same chokepoint. Asserted over HTTP because the
     * claim being guarded is that no path builds a client without asking for the secret — a
     * refactor that reached the SDK another way would pass every unit test and fail here.
     */
    @Test
    void settingCorsOnAGithubConnectionIsRefusedAsABadRequest() {
        UUID id = createGithubConnection();

        // An origin the filter allows, so the request reaches the guard. An unknown origin is
        // refused at 403 before the controller, and no origin at all is its own 400.
        as(session)
                .header(HttpHeaders.ORIGIN, "chrome-extension://e2e-test-extension")
                .when()
                .post("/api/s3/connections/" + id + "/cors")
                .then()
                .statusCode(400);
    }

    /** And an object operation, the other half of the same claim: every one of them builds its
     *  gateway from the stored secret, so none of them can be served for a connector with none. */
    @Test
    void listingTheObjectsOfAGithubConnectionIsRefusedAsABadRequest() {
        UUID id = createGithubConnection();

        as(session)
                .queryParam("connectionId", id.toString())
                .queryParam("bucket", "any-bucket")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(400);
    }
}
