package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsInAnyOrder;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.not;
import static org.hamcrest.Matchers.nullValue;

import com.streamvessel.be.service.storage.azure.AzuriteSupport;
import io.restassured.RestAssured;
import io.restassured.http.ContentType;
import io.restassured.path.json.JsonPath;
import io.restassured.response.Response;
import io.restassured.response.ValidatableResponse;
import io.restassured.specification.RequestSpecification;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** Each case runs with an account key (links lead to Azure) and with a SAS token (links lead here). */
class AzureConnectionE2ETest extends AbstractS3E2ETest {

    private static final String OWNER = "azure-sharer@test.com";
    private static final String RECIPIENT = "azure-recipient@test.com";
    private static final String WITH = "with an account key: {0}";

    private final String container = "c" + UUID.randomUUID();
    private Session owner;
    private Session recipient;
    private String connectionId;

    @BeforeEach
    void signIn() {
        seedUser(OWNER);
        seedUser(RECIPIENT);
        owner = login(OWNER);
        recipient = login(RECIPIENT);
    }

    private void connect(boolean withKey) throws Exception {
        connectionId = as(owner)
                .contentType(ContentType.JSON)
                .body(Map.of(
                        "connector",
                        "azure",
                        "connectionName",
                        "azure",
                        "accessKey",
                        AzuriteSupport.ACCOUNT,
                        "secretKey",
                        withKey ? AzuriteSupport.KEY : AzuriteSupport.accountSas(),
                        "serviceEndpoint",
                        AzuriteSupport.ENDPOINT,
                        "newSecretKey",
                        true,
                        "corsAllowed",
                        false))
                .when()
                .post("/api/s3/connections")
                .then()
                .statusCode(200)
                .extract()
                .path("connection.connectionId");
        as(owner)
                .contentType(ContentType.JSON)
                .body(Map.of("name", container))
                .when()
                .post("/api/s3/connections/{id}/buckets", connectionId)
                .then()
                .statusCode(200);
        for (String key : List.of("shared/a.txt", "shared/sub/b.txt", "shared-not/secret.txt")) {
            assertThat(put(owner, key)).isEqualTo(201);
        }
    }

    private String share(String permission) {
        String shareId = as(owner)
                .contentType(ContentType.JSON)
                .body(Map.of(
                        "connectionId", connectionId,
                        "recipientEmail", RECIPIENT,
                        "bucket", container,
                        "keyPrefix", "shared/",
                        "permission", permission))
                .when()
                .post("/api/s3/shares")
                .then()
                .statusCode(200)
                .extract()
                .path("shareId");
        as(recipient)
                .when()
                .post("/api/s3/shares/received/{id}/accept", connectionId)
                .then()
                .statusCode(204);
        return shareId;
    }

    private String publish(String key, boolean folder) {
        return published(key, folder).getString("token");
    }

    private JsonPath published(String key, boolean folder) {
        return as(owner)
                .contentType(ContentType.JSON)
                .body(Map.of("connectionId", connectionId, "bucket", container, "key", key, "folder", folder))
                .when()
                .post("/api/public-links")
                .then()
                .statusCode(201)
                .extract()
                .jsonPath();
    }

    private RequestSpecification file(Session caller, String key) {
        return as(caller)
                .queryParam("connectionId", connectionId)
                .queryParam("bucket", container)
                .queryParam("key", key);
    }

    private ValidatableResponse listing(Session caller, String folder) {
        return as(caller)
                .queryParam("connectionId", connectionId)
                .queryParam("bucket", container)
                .queryParam("path", folder)
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200);
    }

    private Response uploadLink(Session caller, String key) {
        return file(caller, key)
                .contentType(ContentType.JSON)
                .body(Map.of("contentType", "text/plain"))
                .when()
                .post("/api/s3/object/upload-link");
    }

    private int put(Session caller, String key) throws Exception {
        JsonPath link = uploadLink(caller, key).then().statusCode(200).extract().jsonPath();
        return send("PUT", link.getString("url"), link.getMap("headers"), key).statusCode();
    }

    private Response downloadLink(Session caller, String key) {
        return file(caller, key).when().get("/api/s3/object");
    }

    private Response visitorsFile(String token, String path) {
        return given().queryParam("path", path).when().get("/public/links/{token}/file", token);
    }

    /** A relayed link names the deployment's address; the test's server listens on a port of its own. */
    private static HttpResponse<String> send(String method, String link, Map<String, String> headers, String body)
            throws Exception {
        int relay = link.indexOf("/be/azure/blob/");
        String url = relay < 0 ? link : "http://localhost:" + RestAssured.port + link.substring(relay);
        HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(url))
                .method(
                        method,
                        body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(body));
        new HashMap<>(headers).forEach(request::header);
        try (HttpClient browser = HttpClient.newHttpClient()) {
            return browser.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }
    }

    private static HttpResponse<String> read(String link) throws Exception {
        return send("GET", link, Map.of(), null);
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void theOwnerBrowsesReadsAndDeletes(boolean withKey) throws Exception {
        connect(withKey);

        as(owner)
                .when()
                .get("/api/s3/connections/{id}/buckets", connectionId)
                .then()
                .statusCode(200)
                .body("$", hasItem(container));
        listing(owner, "shared").body("items.key", hasItem("shared/a.txt"));
        String link = downloadLink(owner, "shared/a.txt")
                .then()
                .statusCode(200)
                .extract()
                .path("presignedLink");
        assertThat(link.contains("/be/azure/blob/")).isEqualTo(!withKey);
        assertThat(read(link).body()).isEqualTo("shared/a.txt");

        file(owner, "shared/a.txt").when().delete("/api/s3/object").then().statusCode(200);
        listing(owner, "shared").body("items.key", not(hasItem("shared/a.txt")));
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void aReaderReadsTheSharedFolderAndNothingElse(boolean withKey) throws Exception {
        connect(withKey);
        String shareId = share("READ");

        listing(recipient, "").body("items.key", hasItem("shared/")).body("items.key", not(hasItem("shared-not/")));
        String link = downloadLink(recipient, "shared/a.txt")
                .then()
                .statusCode(200)
                .extract()
                .path("presignedLink");
        assertThat(read(link).body()).isEqualTo("shared/a.txt");
        if (!withKey) {
            assertThat(link).doesNotContain("sig=").doesNotContain(AzuriteSupport.ACCOUNT);
        }

        // What the web app needs to open a shared archive: its size, then a part of it.
        as(recipient)
                .queryParam("bucket", container)
                .queryParam("key", "shared/a.txt")
                .when()
                .get("/api/s3/connections/{id}/item", connectionId)
                .then()
                .statusCode(200)
                .body("size", equalTo("shared/a.txt".length()));
        HttpResponse<String> part = send("GET", link, Map.of("Range", "bytes=7-11"), null);
        assertThat(part.statusCode()).isEqualTo(206);
        assertThat(part.body()).isEqualTo("a.txt");

        downloadLink(recipient, "shared-not/secret.txt").then().statusCode(403);
        uploadLink(recipient, "shared/new.txt").then().statusCode(403);
        file(recipient, "shared/a.txt").when().delete("/api/s3/object").then().statusCode(403);

        as(owner).when().delete("/api/s3/shares/{id}", shareId).then().statusCode(200);
        downloadLink(recipient, "shared/a.txt").then().statusCode(404);
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void aDotSegmentDoesNotLeaveTheSharedFolder(boolean withKey) throws Exception {
        connect(withKey);
        share("FULL");
        String outside = "shared/../shared-not/secret.txt";

        downloadLink(recipient, outside).then().statusCode(422);
        uploadLink(recipient, outside).then().statusCode(422);
        file(recipient, outside).when().get("/api/s3/object/content").then().statusCode(422);
        file(recipient, outside).when().delete("/api/s3/object");

        String kept = downloadLink(owner, "shared-not/secret.txt")
                .then()
                .statusCode(200)
                .extract()
                .path("presignedLink");
        assertThat(read(kept).body()).isEqualTo("shared-not/secret.txt");
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void aWriterAddsFilesAndDoesNotDelete(boolean withKey) throws Exception {
        connect(withKey);
        share("WRITE");

        assertThat(put(recipient, "shared/new.txt")).isEqualTo(201);
        file(recipient, "shared/new.txt").when().delete("/api/s3/object").then().statusCode(403);
        uploadLink(recipient, "shared-not/new.txt").then().statusCode(403);
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void anUploadOnlyRecipientReplacesNothing(boolean withKey) throws Exception {
        connect(withKey);
        share("WRITE_ONLY");

        JsonPath fresh = uploadLink(recipient, "shared/new.txt")
                .then()
                .statusCode(200)
                .extract()
                .jsonPath();
        assertThat(send("PUT", fresh.getString("url"), fresh.getMap("headers"), "first")
                        .statusCode())
                .isEqualTo(201);
        assertThat(send("PUT", fresh.getString("url"), fresh.getMap("headers"), "again")
                        .statusCode())
                .isGreaterThanOrEqualTo(400);
        uploadLink(recipient, "shared/a.txt").then().statusCode(409);
        downloadLink(recipient, "shared/a.txt").then().statusCode(403);

        String uploadId = file(recipient, "shared/big")
                .contentType(ContentType.JSON)
                .body(Map.of())
                .when()
                .post("/api/s3/object/multipart")
                .then()
                .statusCode(200)
                .extract()
                .path("uploadId");
        JsonPath part = file(recipient, "shared/big")
                .contentType(ContentType.JSON)
                .queryParam("uploadId", uploadId)
                .body(Map.of("partNumbers", List.of(1)))
                .when()
                .post("/api/s3/object/multipart/parts")
                .then()
                .statusCode(200)
                .extract()
                .jsonPath();
        String partLink = part.getString("parts[0].url");
        assertThat(partLink).contains("/be/azure/blob/");
        assertThat(send("PUT", partLink, Map.of(), "in parts").statusCode()).isEqualTo(201);
        file(recipient, "shared/big")
                .contentType(ContentType.JSON)
                .queryParam("uploadId", uploadId)
                .body(Map.of("parts", List.of(Map.of("partNumber", 1, "eTag", part.getString("parts[0].eTag")))))
                .when()
                .post("/api/s3/object/multipart/complete")
                .then()
                .statusCode(200);
        String written = downloadLink(owner, "shared/big")
                .then()
                .statusCode(200)
                .extract()
                .path("presignedLink");
        assertThat(read(written).body()).isEqualTo("in parts");
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void aRecipientIsNotToldTheOwnersAccount(boolean withKey) throws Exception {
        connect(withKey);
        share("READ");

        String shown = as(recipient)
                .queryParam("include", "shared")
                .when()
                .get("/api/s3/connections")
                .then()
                .statusCode(200)
                .extract()
                .asString();

        assertThat(shown).contains(connectionId).doesNotContain(AzuriteSupport.ACCOUNT);
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void aVisitorReadsAPublishedFolderUntilItIsRevoked(boolean withKey) throws Exception {
        connect(withKey);
        JsonPath published = published("shared", true);
        String token = published.getString("token");

        given().when()
                .get("/public/links/{token}", token)
                .then()
                .statusCode(200)
                .body("name", equalTo("shared"))
                .body("mcp", equalTo(false));
        given().queryParam("path", "")
                .when()
                .get("/public/links/{token}/list", token)
                .then()
                .statusCode(200)
                .body("items.path", containsInAnyOrder("a.txt", "sub/"));
        String link = visitorsFile(token, "sub/b.txt")
                .then()
                .statusCode(200)
                .extract()
                .path("url");
        HttpResponse<String> read = read(link);
        assertThat(read.body()).isEqualTo("shared/sub/b.txt");
        if (!withKey) {
            assertThat(link).contains("/be/azure/blob/").doesNotContain("sig=");
            assertThat(read.headers().firstValue("X-Content-Type-Options")).hasValue("nosniff");
            assertThat(read.headers().firstValue("Content-Security-Policy").orElse(""))
                    .contains("sandbox");
        }
        visitorsFile(token, "../shared-not/secret.txt").then().statusCode(400);

        as(owner)
                .when()
                .delete("/api/public-links/{id}", published.getString("id"))
                .then()
                .statusCode(204);
        visitorsFile(token, "sub/b.txt").then().statusCode(404);
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void aPublishedFolderAddedToAnAccountIsReadOnly(boolean withKey) throws Exception {
        connect(withKey);
        String token = publish("shared", true);

        as(recipient)
                .contentType(ContentType.JSON)
                .body(Map.of("token", token))
                .when()
                .post("/api/public-links/added")
                .then()
                .statusCode(200)
                .body("connectionId", equalTo(connectionId));

        downloadLink(recipient, "shared/a.txt").then().statusCode(200);
        downloadLink(recipient, "shared-not/secret.txt").then().statusCode(403);
        uploadLink(recipient, "shared/new.txt").then().statusCode(403);
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void aPublishedFileIsReadAndDeletingItsConnectionEndsIt(boolean withKey) throws Exception {
        connect(withKey);
        String token = publish("shared/a.txt", false);
        given().when()
                .get("/public/links/{token}", token)
                .then()
                .statusCode(200)
                .body("size", equalTo("shared/a.txt".length()));
        String link = given().when()
                .get("/public/links/{token}/file", token)
                .then()
                .statusCode(200)
                .extract()
                .path("url");
        assertThat(read(link).body()).isEqualTo("shared/a.txt");

        as(owner).when().delete("/api/s3/connections/{id}", connectionId).then().statusCode(200);

        given().when()
                .get("/public/links/{token}", token)
                .then()
                .statusCode(404)
                .body("name", nullValue());
        if (!withKey) {
            assertThat(read(link).statusCode()).isEqualTo(410);
        }
    }
}
