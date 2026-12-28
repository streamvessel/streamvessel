package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.hasItem;

import com.streamvessel.be.service.storage.azure.AzuriteSupport;
import io.restassured.RestAssured;
import io.restassured.http.ContentType;
import io.restassured.path.json.JsonPath;
import io.restassured.specification.RequestSpecification;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** An Azure connection through the web app's own routes, from saving it to its links. */
class AzureConnectionE2ETest extends AbstractS3E2ETest {

    private static final String EMAIL = "azure@test.com";

    private final String container = "c" + UUID.randomUUID();
    private Session session;
    private String connectionId;

    @BeforeEach
    void signIn() {
        seedUser(EMAIL);
        session = login(EMAIL);
    }

    private static Map<String, Object> form(boolean withKey) {
        return Map.of(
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
                false);
    }

    private RequestSpecification file(String key) {
        return as(session)
                .queryParam("connectionId", connectionId)
                .queryParam("bucket", container)
                .queryParam("key", key);
    }

    /** A relayed link names the deployment's address; the test's server listens on a port of its own. */
    private static String reachable(String link) {
        int relay = link.indexOf("/be/azure/blob/");
        return relay < 0 ? link : "http://localhost:" + RestAssured.port + link.substring(relay);
    }

    private static HttpResponse<String> send(String method, String link, Map<String, String> headers, String body)
            throws Exception {
        HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(reachable(link)))
                .method(
                        method,
                        body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(body));
        headers.forEach(request::header);
        try (HttpClient browser = HttpClient.newHttpClient()) {
            return browser.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }
    }

    private List<String> listed(String folder) {
        return as(session)
                .queryParam("connectionId", connectionId)
                .queryParam("bucket", container)
                .queryParam("path", folder)
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .extract()
                .path("items.key");
    }

    @ParameterizedTest(name = "with an account key: {0}")
    @ValueSource(booleans = {true, false})
    void savesBrowsesUploadsReadsAndDeletes(boolean withKey) throws Exception {
        connectionId = as(session)
                .contentType(ContentType.JSON)
                .body(form(withKey))
                .when()
                .post("/api/s3/connections")
                .then()
                .statusCode(200)
                .extract()
                .path("connection.connectionId");
        as(session)
                .contentType(ContentType.JSON)
                .body(Map.of("name", container))
                .when()
                .post("/api/s3/connections/{id}/buckets", connectionId)
                .then()
                .statusCode(200);
        as(session)
                .when()
                .get("/api/s3/connections/{id}/buckets", connectionId)
                .then()
                .statusCode(200)
                .body("$", hasItem(container));

        JsonPath upload = file("dir/a b.txt")
                .contentType(ContentType.JSON)
                .body(Map.of("contentType", "text/plain"))
                .when()
                .post("/api/s3/object/upload-link")
                .then()
                .statusCode(200)
                .extract()
                .jsonPath();
        assertThat(send("PUT", upload.getString("url"), upload.getMap("headers"), "hello")
                        .statusCode())
                .isEqualTo(201);
        assertThat(listed("dir")).contains("dir/a b.txt");

        String link = file("dir/a b.txt")
                .when()
                .get("/api/s3/object")
                .then()
                .statusCode(200)
                .extract()
                .path("presignedLink");
        HttpResponse<String> read = send("GET", link, Map.of(), null);
        assertThat(read.statusCode()).isEqualTo(200);
        assertThat(read.body()).isEqualTo("hello");
        assertThat(link.contains("/be/azure/blob/")).isEqualTo(!withKey);

        uploadsInParts();

        file("dir/a b.txt").when().delete("/api/s3/object").then().statusCode(200);
        assertThat(listed("dir")).doesNotContain("dir/a b.txt");
    }

    private void uploadsInParts() throws Exception {
        String uploadId = file("dir/big")
                .contentType(ContentType.JSON)
                .body(Map.of())
                .when()
                .post("/api/s3/object/multipart")
                .then()
                .statusCode(200)
                .extract()
                .path("uploadId");
        JsonPath part = file("dir/big")
                .contentType(ContentType.JSON)
                .queryParam("uploadId", uploadId)
                .body(Map.of("partNumbers", List.of(1)))
                .when()
                .post("/api/s3/object/multipart/parts")
                .then()
                .statusCode(200)
                .extract()
                .jsonPath();
        assertThat(send("PUT", part.getString("parts[0].url"), Map.of(), "in parts")
                        .statusCode())
                .isEqualTo(201);
        file("dir/big")
                .contentType(ContentType.JSON)
                .queryParam("uploadId", uploadId)
                .body(Map.of("parts", List.of(Map.of("partNumber", 1, "eTag", part.getString("parts[0].eTag")))))
                .when()
                .post("/api/s3/object/multipart/complete")
                .then()
                .statusCode(200);
        assertThat(listed("dir")).contains("dir/big");
    }
}
