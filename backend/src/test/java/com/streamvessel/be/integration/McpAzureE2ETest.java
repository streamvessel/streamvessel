package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.mcp.audit.AuditLogRepository;
import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenScope;
import com.streamvessel.be.service.storage.azure.AzuriteSupport;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import io.restassured.http.ContentType;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import tools.jackson.databind.JsonNode;

/** The MCP tools on an Azure connection: with an account key (links lead to Azure) and with a SAS token (links lead here). */
class McpAzureE2ETest extends AbstractMcpToolE2ETest {

    private static final String OWNER = "mcp-azure-owner@test.com";
    private static final String RECIPIENT = "mcp-azure-recipient@test.com";
    private static final String WITH = "with an account key: {0}";
    private static final String RELAY = "/be/azure/blob/";

    @Autowired
    private AuditLogRepository auditLogRepository;

    private final String container = "c" + UUID.randomUUID();
    private final List<String> answers = new ArrayList<>();
    private String secret;
    private Long ownerId;
    private Long recipientId;
    private UUID connectionId;
    private McpSyncClient client;

    @BeforeEach
    void seedUsers() {
        ownerId = seedUser(OWNER);
        recipientId = seedUser(RECIPIENT);
    }

    /** Whatever a test did, no answer and no activity row may carry the connection's secret. */
    @AfterEach
    void nothingToldTheSecret() {
        if (client != null) {
            client.close();
        }
        String signature = secret.contains("sig=") ? secret.substring(secret.indexOf("sig=")) : secret;
        assertThat(answers)
                .isNotEmpty()
                .allSatisfy(answer -> assertThat(answer).doesNotContain(secret).doesNotContain(signature));
        assertThat(auditLogRepository.findAll())
                .isNotEmpty()
                .allSatisfy(entry -> assertThat(entry.getObjectKey() + entry.getBucket())
                        .doesNotContain(signature)
                        .doesNotContain(RELAY));
    }

    private void connection(boolean withKey) {
        secret = withKey ? AzuriteSupport.KEY : AzuriteSupport.accountSas();
        connectionId = seedAzureConnection(ownerId, "azure", secret);
        as(login(OWNER))
                .contentType(ContentType.JSON)
                .body(Map.of("name", container))
                .when()
                .post("/api/s3/connections/{id}/buckets", connectionId)
                .then()
                .statusCode(200);
    }

    /** The owner's whole-account key, over a container with a few files. */
    private void ownerWithFiles(boolean withKey) {
        connection(withKey);
        use(mint(ownerId, McpScope.FULL));
        for (String key : List.of("shared/a.txt", "shared/sub/b.txt", "shared-not/secret.txt")) {
            done("write_object", Map.of("key", key, "content", "in " + key));
        }
    }

    private void use(String token) {
        if (client != null) {
            client.close();
        }
        client = connect(token);
        client.initialize();
    }

    private String share(String permission) {
        String shareId = as(login(OWNER))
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
        as(login(RECIPIENT))
                .when()
                .post("/api/s3/shares/received/{id}/accept", connectionId)
                .then()
                .statusCode(204);
        return shareId;
    }

    /** On this test's connection and container, unless the arguments name others. */
    private McpSchema.CallToolResult tool(String name, Map<String, Object> arguments) {
        Map<String, Object> all = new HashMap<>(Map.of("connectionId", connectionId.toString()));
        if (!arguments.containsKey("sourceBucket") && !"list_buckets".equals(name)) {
            all.put("bucket", container);
        }
        all.putAll(arguments);
        McpSchema.CallToolResult result = call(client, name, all);
        answers.add(textOf(result));
        return result;
    }

    private JsonNode done(String name, Map<String, Object> arguments) {
        return jsonOf(tool(name, arguments));
    }

    private String said(String name, Map<String, Object> arguments) {
        McpSchema.CallToolResult result = tool(name, arguments);
        assertThat(result.isError()).as("%s", result).isNotEqualTo(Boolean.TRUE);
        return textOf(result);
    }

    private String refused(String name, Map<String, Object> arguments) {
        McpSchema.CallToolResult result = tool(name, arguments);
        assertThat(result.isError()).as("%s", result).isEqualTo(Boolean.TRUE);
        assertThat(textOf(result)).doesNotContain("too quickly");
        return textOf(result);
    }

    private JsonNode theOnlyConnection() {
        String listed = textOf(call(client, "list_connections", Map.of()));
        answers.add(listed);
        JsonNode connections = jsonOf(call(client, "list_connections", Map.of()));
        return connections.isArray() ? connections.get(0) : connections;
    }

    private String contentOf(String key) {
        return done("read_object", Map.of("key", key)).path("content").asString();
    }

    /** A relayed link names the deployment's address; the test's server listens on a port of its own. */
    private HttpResponse<String> send(String method, String link, JsonNode headers, String body) throws Exception {
        int relay = link.indexOf(RELAY);
        String url = relay < 0 ? link : "http://localhost:" + mcpPort + link.substring(relay);
        HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(url))
                .method(
                        method,
                        body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(body));
        if (headers != null) {
            headers.properties()
                    .forEach(header ->
                            request.header(header.getKey(), header.getValue().asString()));
        }
        try (HttpClient browser = HttpClient.newHttpClient()) {
            return browser.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void theOwnersKeyListsReadsSearchesAndMeasures(boolean withKey) {
        ownerWithFiles(withKey);

        JsonNode connection = theOnlyConnection();
        assertThat(connection.path("id").asString()).isEqualTo(connectionId.toString());
        assertThat(connection.path("storageType").asString()).isEqualTo("azure");
        assertThat(connection.path("limits").asString()).contains("container");
        assertThat(said("list_buckets", Map.of())).contains(container);

        assertThat(done("list_objects", Map.of("prefix", "")).path("folders").toString())
                .contains("shared/", "shared-not/");
        assertThat(keysOf(done("find_objects", Map.of("glob", "*.txt", "prefix", "shared/"))))
                .containsExactlyInAnyOrder("shared/a.txt", "shared/sub/b.txt");
        assertThat(done("stat_prefix", Map.of("prefix", "shared/"))
                        .path("objects")
                        .asInt())
                .isEqualTo(2);
        assertThat(done("measure_bucket", Map.of()).path("objects").asInt()).isEqualTo(3);
        assertThat(contentOf("shared/a.txt")).isEqualTo("in shared/a.txt");
        assertThat(done("get_object_metadata", Map.of("key", "shared/a.txt"))
                        .path("contentType")
                        .asString())
                .isEqualTo("text/plain");
        assertThat(done("get_storage_class", Map.of("key", "shared/a.txt"))
                        .path("storageClass")
                        .asString())
                .isEqualTo("Hot");
        assertThat(refused("read_object", Map.of("key", "absent.txt"))).contains("NoSuchKey");
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void theOwnersKeyChangesFiles(boolean withKey) {
        ownerWithFiles(withKey);
        String key = "shared/a.txt";

        assertThat(refused("write_object", Map.of("key", key, "content", "x"))).contains("already exists");
        String eTag =
                done("get_object_metadata", Map.of("key", key)).path("etag").asString();
        done("write_object", Map.of("key", key, "content", "second", "ifMatch", eTag));
        assertThat(refused("write_object", Map.of("key", key, "content", "third", "ifMatch", eTag)))
                .contains("changed since you read it");
        assertThat(contentOf(key)).isEqualTo("second");

        JsonNode metadata = done("set_object_metadata", Map.of("key", key, "set", Map.of("Author", "me")));
        assertThat(metadata.path("userMetadata").path("author").asString()).isEqualTo("me");
        done("set_object_metadata", Map.of("key", key, "set", Map.of("my-team", "a")));
        assertThat(refused("set_object_metadata", Map.of("key", key, "set", Map.of("my-team", "b"))))
                .contains("letters, digits and _");

        Map<String, Object> there = Map.of(
                "sourceBucket",
                container,
                "sourceKey",
                key,
                "destinationBucket",
                container,
                "destinationKey",
                "copies/a.txt");
        done("copy_object", there);
        assertThat(contentOf("copies/a.txt")).isEqualTo("second");
        assertThat(refused("move_object", there)).contains("already exists");
        Map<String, Object> over = new HashMap<>(there);
        over.put("overwrite", true);
        done("move_object", over);
        assertThat(done("get_object_metadata", Map.of("key", key))
                        .path("exists")
                        .asBoolean())
                .isFalse();

        said("delete_object", Map.of("key", "copies/a.txt"));
        assertThat(done("delete_objects", Map.of("keys", List.of("copies/a.txt", "none.txt")))
                        .path("refused")
                        .asInt())
                .isZero();
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void theOwnersKeyCopiesMovesAndDeletesFolders(boolean withKey) {
        ownerWithFiles(withKey);
        Map<String, Object> folders = Map.of(
                "sourceBucket",
                container,
                "sourcePrefix",
                "shared/",
                "destinationBucket",
                container,
                "destinationPrefix",
                "copied/");
        assertThat(done("copy_prefix", folders).path("copied").asInt()).isEqualTo(2);
        Map<String, Object> moved = new HashMap<>(folders);
        moved.put("destinationPrefix", "moved/");
        assertThat(done("move_prefix", moved).path("copied").asInt()).isEqualTo(2);
        assertThat(keysOf(done("list_objects", Map.of("recursive", true))))
                .containsExactlyInAnyOrder(
                        "copied/a.txt", "copied/sub/b.txt", "moved/a.txt", "moved/sub/b.txt", "shared-not/secret.txt");
        assertThat(done("delete_prefix", Map.of("keyPrefix", "moved/"))
                        .path("deleted")
                        .asInt())
                .isEqualTo(2);
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void linksCarryOneFileEach(boolean withKey) throws Exception {
        ownerWithFiles(withKey);

        JsonNode down = done("create_download_link", Map.of("key", "shared/a.txt", "expiresInMinutes", 600));
        String url = down.path("url").asString();
        assertThat(down.path("expiresInMinutes").asInt()).isEqualTo(60);
        assertThat(url.contains(RELAY)).isEqualTo(!withKey);
        assertThat(send("GET", url, null, null).body()).isEqualTo("in shared/a.txt");
        assertThat(done("create_download_links", Map.of("keys", List.of("shared/a.txt", "shared/../x")))
                        .path("created")
                        .asInt())
                .isEqualTo(1);

        JsonNode up = done(
                "create_upload_link",
                Map.of("key", "up.csv", "contentType", "text/csv", "userMetadata", Map.of("team", "a")));
        String uploadUrl = up.path("url").asString();
        assertThat(send("PUT", uploadUrl, up.path("headers"), "a,b").statusCode())
                .isEqualTo(201);
        assertThat(send("PUT", uploadUrl, up.path("headers"), "c,d").statusCode())
                .as("a link made without overwrite creates only")
                .isGreaterThanOrEqualTo(400);
        assertThat(contentOf("up.csv")).isEqualTo("a,b");
        assertThat(done("get_object_metadata", Map.of("key", "up.csv"))
                        .path("userMetadata")
                        .path("team")
                        .asString())
                .isEqualTo("a");
    }

    /** What the notes promise: a link already made lasts its time, and dies with the connection. */
    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {false})
    void aRelayedLinkOutlivesItsKeyAndEndsWithTheConnection(boolean withKey) throws Exception {
        ownerWithFiles(withKey);
        String url = done("create_download_link", Map.of("key", "shared/a.txt"))
                .path("url")
                .asString();
        client.close();
        client = null;
        mcpTokenService.list(ownerId).forEach(token -> mcpTokenService.revoke(ownerId, token.getId()));

        assertThat(send("GET", url, null, null).statusCode()).isEqualTo(200);

        as(login(OWNER))
                .when()
                .delete("/api/s3/connections/{id}", connectionId)
                .then()
                .statusCode(200);
        assertThat(send("GET", url, null, null).statusCode()).isEqualTo(410);
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void aLargeFileGoesUpInParts(boolean withKey) throws Exception {
        ownerWithFiles(withKey);
        String key = "big.bin";
        JsonNode started = done("start_multipart_upload", Map.of("key", key, "contentType", "text/plain"));
        String uploadId = started.path("uploadId").asString();
        assertThat(started.path("note").asString()).contains("week").doesNotContain("billed");

        JsonNode parts = done(
                        "presign_upload_parts", Map.of("key", key, "uploadId", uploadId, "partNumbers", List.of(1, 2)))
                .path("parts");
        List<Map<String, Object>> uploaded = new ArrayList<>();
        for (JsonNode part : parts) {
            int number = part.path("partNumber").asInt();
            assertThat(send("PUT", part.path("url").asString(), null, "part" + number)
                            .statusCode())
                    .isEqualTo(201);
            uploaded.add(Map.of("partNumber", number, "eTag", part.path("eTag").asString()));
        }
        Map<String, Object> complete = Map.of("key", key, "uploadId", uploadId, "parts", uploaded);
        done("complete_multipart_upload", complete);
        assertThat(contentOf(key)).isEqualTo("part1part2");

        // The answer was lost, and the caller asks again.
        done("complete_multipart_upload", complete);
        use(mint(ownerId, McpScope.WRITE));
        done("complete_multipart_upload", complete);

        String other = done("start_multipart_upload", Map.of("key", "other.bin"))
                .path("uploadId")
                .asString();
        assertThat(refused(
                        "complete_multipart_upload",
                        Map.of("key", key, "uploadId", other, "parts", List.of(Map.of("partNumber", 1, "eTag", "x")))))
                .contains("already has that name");
        assertThat(said("abort_multipart_upload", Map.of("key", "other.bin", "uploadId", other)))
                .contains("nothing to discard")
                .contains("week")
                .doesNotContain("Nothing was written");
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void whatAzureLacksIsRefusedInWords(boolean withKey) {
        ownerWithFiles(withKey);

        assertThat(refused("check_bucket_exposure", Map.of())).contains("S3 connections only");
        assertThat(refused("list_multipart_uploads", Map.of())).contains("Azure", "week");
        assertThat(refused(
                        "abort_unfinished_uploads",
                        Map.of("uploads", List.of(Map.of("key", "a", "uploadId", "u")), "includeRecent", true)))
                .contains("Azure", "week");
        assertThat(refused("set_storage_class", Map.of("key", "shared/a.txt", "storageClass", "Cool")))
                .contains("access tier")
                .contains("Nothing was changed");
    }

    /** A key limited to one folder: no path of Azure's leads out of it. */
    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void aScopedKeyStaysInItsFolder(boolean withKey) {
        ownerWithFiles(withKey);
        McpTokenScope folder = McpTestAccess.scope(connectionId, container, "shared/");
        use(mintScoped(ownerId, McpScope.FULL, folder));

        assertThat(theOnlyConnection().path("bucketPath").asString()).isEqualTo(container + "/shared/");
        assertThat(contentOf("shared/a.txt")).isEqualTo("in shared/a.txt");
        for (String outside : List.of(
                "shared-not/secret.txt",
                "shared",
                "shared/../shared-not/secret.txt",
                "shared/./../shared-not/secret.txt",
                "shared/..\\shared-not\\secret.txt",
                "shared/sub/../../shared-not/secret.txt")) {
            // A key of its own each time: one makes only so many calls a minute.
            use(mintScoped(ownerId, McpScope.FULL, folder));
            Map<String, Object> key = Map.of("key", outside);
            refused("read_object", key);
            refused("create_download_link", key);
            if (outside.contains("/")) {
                refused("get_object_metadata", key);
            }
            refused("write_object", Map.of("key", outside, "content", "x", "overwrite", true));
            refused("create_upload_link", Map.of("key", outside, "overwrite", true));
            tool("delete_object", key);
            refused(
                    "copy_object",
                    Map.of(
                            "sourceBucket", container,
                            "sourceKey", outside,
                            "destinationBucket", container,
                            "destinationKey", "shared/stolen.txt"));
        }
        assertThat(refused("read_object", Map.of("key", "shared/../shared-not/secret.txt")))
                .contains("“.” or “..”");
        for (String prefix : List.of("shared-not/", "shared/../shared-not/", "shared/../")) {
            use(mintScoped(ownerId, McpScope.FULL, folder));
            refused("list_objects", Map.of("prefix", prefix));
            refused("find_objects", Map.of("prefix", prefix, "glob", "*"));
            refused("stat_prefix", Map.of("prefix", prefix));
            refused("delete_prefix", Map.of("keyPrefix", prefix));
            refused(
                    "move_prefix",
                    Map.of(
                            "sourceBucket", container,
                            "sourcePrefix", prefix,
                            "destinationBucket", container,
                            "destinationPrefix", "shared/stolen/"));
        }
        use(mintScoped(ownerId, McpScope.FULL, folder));
        for (String system : List.of("$web", "$logs", "$root", ".", "..", container + "/shared")) {
            refused("list_objects", Map.of("bucket", system));
            refused("read_object", Map.of("bucket", system, "key", "shared/a.txt"));
            refused("write_object", Map.of("bucket", system, "key", "shared/x.txt", "content", "x"));
        }

        use(mint(ownerId, McpScope.FULL));
        assertThat(contentOf("shared-not/secret.txt")).isEqualTo("in shared-not/secret.txt");
        assertThat(keysOf(done("list_objects", Map.of("recursive", true))))
                .containsExactlyInAnyOrder("shared/a.txt", "shared/sub/b.txt", "shared-not/secret.txt");
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void aKeyThatMayPurgeHistoryIsToldItReachesNoneOnAzure(boolean withKey) {
        ownerWithFiles(withKey);
        use(mint(ownerId, FilePermissions.of(FilePermission.values())));

        List<String> allowed = new ArrayList<>();
        theOnlyConnection().path("allowed").forEach(operation -> allowed.add(operation.asString()));
        assertThat(allowed).containsExactlyInAnyOrder("LIST", "OPEN", "WRITE", "REPLACE", "DELETE");
        assertThat(contentOf("shared/a.txt")).isEqualTo("in shared/a.txt");
        var versioning = done("get_bucket_versioning", Map.of());
        assertThat(versioning.path("status").asString()).isEqualTo("NOT_REPORTED");
        assertThat(versioning.path("history").asString()).isEqualTo("NONE");
        assertThat(versioning.path("note").asString()).contains("treat overwrites and deletes as final");

        Map<String, Object> version = Map.of("key", "shared/a.txt", "versionId", "1");
        assertThat(refused("list_object_versions", Map.of("key", "shared/a.txt")))
                .contains("Azure");
        for (String name : List.of(
                "read_object_version",
                "create_version_download_link",
                "get_object_version_metadata",
                "restore_object_version",
                "delete_object_version")) {
            assertThat(refused(name, version)).as(name).contains("This is an Azure connection");
        }
        assertThat(refused("undelete_objects", Map.of("keys", List.of("shared/a.txt"))))
                .contains("This is an Azure connection");
        assertThat(contentOf("shared/a.txt")).isEqualTo("in shared/a.txt");
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void aRecipientsKeyWorksInTheSharedFolderAndIsNotToldTheOwnersAccount(boolean withKey) {
        ownerWithFiles(withKey);
        String shareId = share("READ");
        answers.clear();
        use(mint(recipientId, McpScope.FULL));

        JsonNode connection = theOnlyConnection();
        assertThat(connection.path("owned").asBoolean()).isFalse();
        assertThat(connection.path("storageType").asString()).isEqualTo("azure");
        assertThat(connection.path("ownerEmail").asString()).isEqualTo(OWNER);
        assertThat(contentOf("shared/a.txt")).isEqualTo("in shared/a.txt");
        refused("read_object", Map.of("key", "shared-not/secret.txt"));
        refused("read_object", Map.of("key", "shared/../shared-not/secret.txt"));
        refused("read_object", Map.of("key", "shared/absent.txt"));
        refused("write_object", Map.of("key", "shared/new.txt", "content", "x"));
        refused("delete_object", Map.of("key", "shared/a.txt"));
        refused("list_objects", Map.of("bucket", "$logs"));
        assertThat(refused("check_bucket_exposure", Map.of())).contains("not found");
        if (!withKey) {
            // An account key's link has to lead to the account itself.
            done("create_download_link", Map.of("key", "shared/a.txt"));
        }
        assertThat(answers)
                .allSatisfy(answer -> assertThat(answer)
                        .doesNotContain(AzuriteSupport.ACCOUNT)
                        .doesNotContain(URI.create(AzuriteSupport.ENDPOINT).getAuthority()));

        as(login(OWNER)).when().delete("/api/s3/shares/{id}", shareId).then().statusCode(200);
        assertThat(refused("read_object", Map.of("key", "shared/a.txt"))).contains("not found");
    }
}
