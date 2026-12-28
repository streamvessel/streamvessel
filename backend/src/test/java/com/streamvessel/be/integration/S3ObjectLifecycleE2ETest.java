package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.hasItems;
import static org.hamcrest.Matchers.is;
import static org.hamcrest.Matchers.not;
import static org.hamcrest.Matchers.notNullValue;
import static org.hamcrest.Matchers.nullValue;

import io.restassured.http.ContentType;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class S3ObjectLifecycleE2ETest extends AbstractS3E2ETest {

    private static final String EMAIL = "objects@test.com";
    private static final String BUCKET = "object-lifecycle-bucket";

    private UUID connectionId;
    private Session session;

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        Long userId = seedUser(EMAIL);
        connectionId = seedConnection(userId, "objects");
        session = login(EMAIL);
    }

    private void upload(String key, String content) {
        as(session)
                .multiPart("file", "f.txt", content.getBytes(), "text/plain")
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("key", key)
                .when()
                .post("/api/s3/object/content")
                .then()
                .statusCode(200);
    }

    @Test
    void uploadListPresignDownloadDelete() {
        String key = "folder/hello.txt";
        upload(key, "hello world");

        as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("path", "folder")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.key", hasItem(key))
                // Essentially all production traffic takes this path: an unrestricted connection
                // is handed the raw gateway, not the scoped decorator, which reports FULL everywhere.
                .body("items.find { it.key == 'folder/' }.permission", is("FULL"));

        as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("key", key)
                .when()
                .get("/api/s3/object")
                .then()
                .statusCode(200)
                .body("presignedLink", containsString("/folder/hello.txt"));

        byte[] body = as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("key", key)
                .when()
                .get("/api/s3/object/content")
                .then()
                .statusCode(200)
                .extract()
                .asByteArray();
        assertThat(body).isEqualTo("hello world".getBytes());

        as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("key", key)
                .when()
                .delete("/api/s3/object")
                .then()
                .statusCode(200);

        as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("path", "folder")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.key", not(hasItem(key)));
    }

    @Test
    void listPage_walksAFolderAPageAtATime() {
        upload("paged/a.txt", "a");
        upload("paged/b.txt", "b");
        upload("paged/c.txt", "c");
        String token = as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("path", "paged")
                .queryParam("limit", "2")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.key", hasItems("paged/a.txt", "paged/b.txt"))
                .body("items.key", not(hasItem("paged/c.txt")))
                .body("nextContinuationToken", notNullValue())
                .extract()
                .path("nextContinuationToken");

        as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("path", "paged")
                .queryParam("limit", "2")
                .queryParam("continuationToken", token)
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.key", contains("paged/c.txt"))
                .body("nextContinuationToken", nullValue());
    }

    @Test
    void listPage_foldersAndAllModes() {
        upload("tree/sub1/a.txt", "a");
        upload("tree/top.txt", "t");
        as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("path", "tree")
                .queryParam("mode", "folders")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.key", contains("tree/sub1/"))
                .body("nextContinuationToken", nullValue());

        as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("path", "tree")
                .queryParam("mode", "all")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(200)
                .body("items.key", contains("tree/sub1/a.txt", "tree/top.txt"))
                .body("nextContinuationToken", nullValue());

        as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("mode", "recursive")
                .when()
                .get("/api/s3/list/page")
                .then()
                .statusCode(400);
    }

    @Test
    void presign_internalAndUploadVariants_returnLinks() {
        String key = "p/obj.txt";
        upload(key, "data");
        as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("key", key)
                .queryParam("internal", "true")
                .when()
                .get("/api/s3/object")
                .then()
                .statusCode(200)
                .body("presignedLink", notNullValue());
        as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("key", key)
                .queryParam("internal", "true")
                .queryParam("upload", "true")
                .when()
                .get("/api/s3/object")
                .then()
                .statusCode(200)
                .body("presignedLink", notNullValue());
    }

    // The storage answers the forced type, not the stored one: HTML named photo.png arrives as an
    // image, inline, and never as HTML the tab would run.
    @Test
    void presign_inline_isAnsweredAsTheNamedTypeInlineAndRefusedOutsideAnInternalDownload() throws Exception {
        upload("p/photo.png", "<html><script>alert(1)</script></html>");
        String link = presign("p/photo.png", "true", null)
                .then()
                .statusCode(200)
                .extract()
                .path("presignedLink");

        HttpResponse<Void> answer = HttpClient.newHttpClient()
                .send(HttpRequest.newBuilder(URI.create(link)).GET().build(), HttpResponse.BodyHandlers.discarding());

        assertThat(answer.statusCode()).isEqualTo(200);
        assertThat(answer.headers().firstValue("Content-Type")).hasValue("image/png");
        assertThat(answer.headers().firstValue("Content-Disposition"))
                .hasValueSatisfying(d -> assertThat(d).startsWith("inline"));
        presign("p/photo.png", null, null).then().statusCode(400);
        presign("p/photo.png", "true", "true").then().statusCode(400);
    }

    private io.restassured.response.Response presign(String key, String internal, String upload) {
        var request = as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("key", key)
                .queryParam("inline", "true");
        if (internal != null) {
            request.queryParam("internal", internal);
        }
        if (upload != null) {
            request.queryParam("upload", upload);
        }
        return request.when().get("/api/s3/object");
    }

    @Test
    void metadata_setThenGet_roundTripsUserMetadata() {
        String key = "m/obj.txt";
        upload(key, "data");
        String metaBody = """
                {"metadata":[],"userMetadata":[{"key":"owner","value":"alex"},
                 {"key":"original-name","value":"Gr\u00fc\u00dfe \u65e5\u672c.mp4"}]}
                """;
        as(session)
                .contentType(ContentType.JSON)
                .body(metaBody)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("key", key)
                .when()
                .post("/api/s3/object/metadata")
                .then()
                .statusCode(200);

        as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("key", key)
                .when()
                .get("/api/s3/object/metadata")
                .then()
                .statusCode(200)
                .body("userMetadata.find { it.key == 'owner' }.value", org.hamcrest.Matchers.equalTo("alex"))
                .body(
                        "userMetadata.find { it.key == 'original-name' }.value",
                        org.hamcrest.Matchers.equalTo("Gr\u00fc\u00dfe \u65e5\u672c.mp4"));
    }

    @Test
    void copyObject_andMove_behaveCorrectly() {
        upload("src/orig.txt", "payload");

        String copyBody = """
                {"sourceBucket":"%s","sourceKey":"src/orig.txt",
                 "destinationBucket":"%s","destinationKey":"dst/copy.txt","deleteAfterCopy":false}
                """.formatted(BUCKET, BUCKET);
        as(session)
                .contentType(ContentType.JSON)
                .body(copyBody)
                .queryParam("connectionId", connectionId.toString())
                .when()
                .post("/api/s3/object/copy")
                .then()
                .statusCode(200)
                .body("key", org.hamcrest.Matchers.equalTo("dst/copy.txt"));
        assertThat(objectExists(BUCKET, "src/orig.txt")).isTrue();
        assertThat(objectExists(BUCKET, "dst/copy.txt")).isTrue();

        String moveBody = """
                {"sourceBucket":"%s","sourceKey":"src/orig.txt",
                 "destinationBucket":"%s","destinationKey":"dst/moved.txt","deleteAfterCopy":true}
                """.formatted(BUCKET, BUCKET);
        as(session)
                .contentType(ContentType.JSON)
                .body(moveBody)
                .queryParam("connectionId", connectionId.toString())
                .when()
                .post("/api/s3/object/copy")
                .then()
                .statusCode(200);
        assertThat(objectExists(BUCKET, "src/orig.txt")).isFalse();
        assertThat(objectExists(BUCKET, "dst/moved.txt")).isTrue();
    }

    /** The REST tier is where this was exposed — MCP already refused it a layer above. */
    @Test
    void copyObject_ontoItselfWithDeleteAfterCopy_isRefusedAndTheObjectSurvives() {
        upload("self/keep.txt", "precious");

        String body = """
                {"sourceBucket":"%s","sourceKey":"self/keep.txt",
                 "destinationBucket":"%s","destinationKey":"self/keep.txt","deleteAfterCopy":true}
                """.formatted(BUCKET, BUCKET);
        int status = as(session)
                .contentType(ContentType.JSON)
                .body(body)
                .queryParam("connectionId", connectionId.toString())
                .when()
                .post("/api/s3/object/copy")
                .then()
                .extract()
                .statusCode();

        // Survival first: it is the invariant. The status is only how the refusal is reported.
        assertThat(objectExists(BUCKET, "self/keep.txt"))
                .as("the object was deleted by a move onto its own key")
                .isTrue();
        assertThat(status).isEqualTo(400);
    }

    @Test
    void delete_byKeyPrefix_removesAllUnderPrefix() {
        upload("bulk/a.txt", "a");
        upload("bulk/b.txt", "b");
        as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .queryParam("keyPrefix", "bulk/")
                .when()
                .delete("/api/s3/object")
                .then()
                .statusCode(200);
        assertThat(objectExists(BUCKET, "bulk/a.txt")).isFalse();
        assertThat(objectExists(BUCKET, "bulk/b.txt")).isFalse();
    }

    @Test
    void delete_withNeitherKeyNorPrefix_returns400() {
        as(session)
                .queryParam("connectionId", connectionId.toString())
                .queryParam("bucket", BUCKET)
                .when()
                .delete("/api/s3/object")
                .then()
                .statusCode(400);
    }
}
