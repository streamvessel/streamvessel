package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.McpTestAccess;
import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpScope;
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
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.JsonNode;

/**
 * The version tools on an Azure account that keeps versions, with an account key and with a SAS token.
 * Azurite takes no link signed for one version, so an account key's is not opened here.
 */
class McpAzureVersionToolsE2ETest extends AbstractMcpToolE2ETest {

    private static final String OWNER = "mcp-azure-versions-owner@test.com";
    private static final String RECIPIENT = "mcp-azure-versions-recipient@test.com";
    private static final String WITH = "with an account key: {0}";
    private static final String RELAY = "/be/azure/blob/";
    private static final String KEY = "shared/a.txt";
    private static final String DELETED = "shared/gone.txt";
    private static final String OUTSIDE = "private/secret.txt";
    private static final String OUTSIDE_DELETED = "private/gone.txt";
    private static final String MAY_BE_OFF = "does not tell whether this storage account keeps versions";

    private final String container = "c" + UUID.randomUUID();
    private Long ownerId;
    private Long recipientId;
    private UUID connectionId;
    private String secret;
    private final List<String> answers = new ArrayList<>();
    private McpSyncClient client;

    @BeforeEach
    void seedUsers() {
        ownerId = seedUser(OWNER);
        recipientId = seedUser(RECIPIENT);
    }

    @AfterEach
    void nothingToldTheSecret() {
        if (client != null) {
            client.close();
        }
        String signature = secret.contains("sig=") ? secret.substring(secret.indexOf("sig=")) : secret;
        assertThat(answers).isNotEmpty().allSatisfy(answer -> assertThat(answer).doesNotContain(signature));
    }

    private void connection(boolean versioned, String storedSecret) {
        secret = storedSecret;
        connectionId = seedAzureConnection(
                ownerId,
                "azure",
                versioned ? AzuriteSupport.VERSIONED_ACCOUNT : AzuriteSupport.ACCOUNT,
                versioned ? AzuriteSupport.VERSIONED_ENDPOINT : AzuriteSupport.ENDPOINT,
                secret);
        as(login(OWNER))
                .contentType(ContentType.JSON)
                .body(Map.of("name", container))
                .when()
                .post("/api/s3/connections/{id}/buckets", connectionId)
                .then()
                .statusCode(200);
    }

    private static String sas(String permissions) {
        return AzuriteSupport.accountSas(AzuriteSupport.VERSIONED_ACCOUNT, permissions);
    }

    /** Two versions of a file and a deleted one, in the folder that is shared and in one that is not. */
    private void filesWithHistory(boolean withKey) {
        connection(true, withKey ? AzuriteSupport.KEY : sas("rwdlacupx"));
        useEveryPermission();
        for (String key : List.of(KEY, OUTSIDE)) {
            write(key, "one");
            write(key, "two");
        }
        for (String key : List.of(DELETED, OUTSIDE_DELETED)) {
            write(key, "kept");
            deleteFile(key);
        }
        // A key makes only so many calls a minute.
        useEveryPermission();
    }

    private void write(String key, String text) {
        done("write_object", Map.of("key", key, "content", text, "overwrite", true));
    }

    private void deleteFile(String key) {
        assertThat(tool("delete_object", Map.of("key", key)).isError()).isNotEqualTo(Boolean.TRUE);
    }

    private static FilePermissions everyPermission() {
        return FilePermissions.of(FilePermission.values());
    }

    private void useEveryPermission() {
        use(mint(ownerId, everyPermission()));
    }

    private void use(String token) {
        if (client != null) {
            client.close();
        }
        client = connect(token);
        client.initialize();
    }

    private void share(String permission, String history) {
        as(login(OWNER))
                .contentType(ContentType.JSON)
                .body(Map.of(
                        "connectionId", connectionId,
                        "recipientEmail", RECIPIENT,
                        "bucket", container,
                        "keyPrefix", "shared/",
                        "permission", permission,
                        "history", history))
                .when()
                .post("/api/s3/shares")
                .then()
                .statusCode(200);
        as(login(RECIPIENT))
                .when()
                .post("/api/s3/shares/received/{id}/accept", connectionId)
                .then()
                .statusCode(204);
    }

    private McpSchema.CallToolResult tool(String name, Map<String, Object> arguments) {
        Map<String, Object> all = new HashMap<>(Map.of("connectionId", connectionId.toString(), "bucket", container));
        all.putAll(arguments);
        McpSchema.CallToolResult result = call(client, name, all);
        answers.add(textOf(result));
        return result;
    }

    private JsonNode done(String name, Map<String, Object> arguments) {
        return jsonOf(tool(name, arguments));
    }

    private String refused(String name, Map<String, Object> arguments) {
        McpSchema.CallToolResult result = tool(name, arguments);
        assertThat(result.isError()).as("%s %s", name, result).isEqualTo(Boolean.TRUE);
        assertThat(textOf(result)).doesNotContain("too quickly");
        return textOf(result);
    }

    private JsonNode history(String key) {
        return done("list_object_versions", Map.of("key", key));
    }

    private String versionId(String key, int at) {
        return history(key).path("versions").get(at).path("versionId").asString();
    }

    private String contentOf(String key) {
        return done("read_object", Map.of("key", key)).path("content").asString();
    }

    private static List<String> texts(JsonNode array) {
        List<String> texts = new ArrayList<>();
        array.forEach(text -> texts.add(text.asString()));
        return texts;
    }

    private List<String> allowed() {
        JsonNode connections = jsonOf(call(client, "list_connections", Map.of()));
        return texts((connections.isArray() ? connections.get(0) : connections).path("allowed"));
    }

    private static Map<String, Object> version(String key, String versionId) {
        return Map.of("key", key, "versionId", versionId);
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void aKeyWithHistorySeesReadsAndRestoresAnOldVersion(boolean withKey) throws Exception {
        filesWithHistory(withKey);

        assertThat(allowed()).contains("HISTORY", "PURGE");
        JsonNode versioning = done("get_bucket_versioning", Map.of());
        assertThat(versioning.path("status").asString()).isEqualTo("NOT_REPORTED");
        assertThat(versioning.path("history").asString()).isEqualTo("PURGE");
        assertThat(versioning.path("note").asString()).contains(MAY_BE_OFF, "treat", "as final");

        JsonNode listed = history(KEY);
        assertThat(listed.path("versions")).hasSize(2);
        assertThat(listed.path("note").asString()).contains(MAY_BE_OFF);
        String current = listed.path("versions").get(0).path("versionId").asString();
        String first = listed.path("versions").get(1).path("versionId").asString();
        assertThat(done("read_object_version", version(KEY, first))
                        .path("content")
                        .asString())
                .isEqualTo("one");
        assertThat(done("get_object_version_metadata", version(KEY, first))
                        .path("size")
                        .asInt())
                .isEqualTo(3);
        String link = done("create_version_download_link", version(KEY, first))
                .path("url")
                .asString();
        assertThat(link.contains(RELAY)).isEqualTo(!withKey);
        if (!withKey) {
            assertThat(opened(link)).isEqualTo("one");
        }

        assertThat(refused(
                        "restore_object_version",
                        Map.of("key", KEY, "versionId", first, "expectedCurrentVersionId", first)))
                .contains("changed since you looked");
        JsonNode restored = done(
                "restore_object_version", Map.of("key", KEY, "versionId", first, "expectedCurrentVersionId", current));
        assertThat(restored.path("replacedVersionId").asString()).isEqualTo(current);
        assertThat(contentOf(KEY)).isEqualTo("one");
        assertThat(history(KEY).path("versions")).hasSize(3);
    }

    /** A relayed link names the deployment's address; the test's server listens on a port of its own. */
    private String opened(String link) throws Exception {
        URI here = URI.create("http://localhost:" + mcpPort + link.substring(link.indexOf(RELAY)));
        try (HttpClient browser = HttpClient.newHttpClient()) {
            return browser.send(HttpRequest.newBuilder(here).build(), HttpResponse.BodyHandlers.ofString())
                    .body();
        }
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void deletedFilesAreListedAndComeBack(boolean withKey) {
        filesWithHistory(withKey);

        JsonNode folder = done("list_object_versions", Map.of("prefix", "shared/"));
        assertThat(folder.path("versions").toString()).contains(DELETED).doesNotContain("private/");
        assertThat(folder.path("note").asString()).contains(MAY_BE_OFF, "list one file by key", "when a file was");
        JsonNode deletion = history(DELETED).path("versions").get(0);
        assertThat(deletion.path("deleteMarker").asBoolean()).isTrue();
        assertThat(deletion.path("lastModified").isString()).isFalse();

        JsonNode undeleted = done("undelete_objects", Map.of("keys", List.of(DELETED, KEY, "shared/never.txt")));
        assertThat(texts(undeleted.path("restored"))).containsExactly(DELETED);
        assertThat(texts(undeleted.path("notDeleted"))).containsExactly(KEY);
        assertThat(texts(undeleted.path("nothingToRestore"))).containsExactly("shared/never.txt");
        assertThat(texts(undeleted.path("archived"))).isEmpty();
        assertThat(undeleted.path("note").asString()).contains(MAY_BE_OFF);
        assertThat(contentOf(DELETED)).isEqualTo("kept");

        assertThat(texts(done("undelete_objects", Map.of("prefix", "private/")).path("restored")))
                .containsExactly(OUTSIDE_DELETED);
        assertThat(contentOf(OUTSIDE_DELETED)).isEqualTo("kept");
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void onlyAnOldVersionIsDeletedForGood(boolean withKey) {
        filesWithHistory(withKey);
        String current = versionId(KEY, 0);
        String first = versionId(KEY, 1);

        for (String notOld : List.of(current, "null", "deleted")) {
            assertThat(refused("delete_object_version", version(KEY, notOld)))
                    .as(notOld)
                    .contains("only an old version", "Nothing was deleted");
        }
        use(mint(ownerId, FilePermissions.of(FilePermission.HISTORY, FilePermission.PURGE_HISTORY)));
        assertThat(refused("delete_object_version", version(KEY, current)))
                .contains("only an old version")
                .doesNotContain("Replace and delete");
        assertThat(done("delete_object_version", version(KEY, first))
                        .path("note")
                        .asString())
                .contains("soft delete");

        useEveryPermission();
        assertThat(history(KEY).path("versions")).hasSize(1);
        assertThat(contentOf(KEY)).isEqualTo("two");
        JsonNode newest = jsonOf(
                        call(client, "list_connection_activity", Map.of("connectionId", connectionId.toString())))
                .path("entries")
                .get(0);
        assertThat(newest.path("action").asString()).isEqualTo("PURGE");
        assertThat(newest.path("outcome").asString()).isEqualTo("COMPLETED");
        assertThat(newest.path("versionId").asString()).isEqualTo(first);
    }

    @Test
    void aSasTokenThatMayNotDeleteVersionsSaysWhichPermissionIsMissing() {
        connection(true, sas("rwdlacup"));
        useEveryPermission();
        write(KEY, "one");
        write(KEY, "two");

        assertThat(done("get_bucket_versioning", Map.of()).path("history").asString())
                .isEqualTo("SEE");
        assertThat(refused("delete_object_version", version(KEY, versionId(KEY, 1))))
                .contains("Delete version permission (x)", "Nothing was deleted");
        assertThat(history(KEY).path("versions")).hasSize(2);
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void anAccountThatKeepsNoVersionsNeverReadsAsAFileWithNoHistory(boolean withKey) {
        connection(false, withKey ? AzuriteSupport.KEY : AzuriteSupport.accountSas());
        useEveryPermission();
        write(KEY, "one");
        write(KEY, "two");

        JsonNode listed = history(KEY);
        assertThat(listed.path("versions")).hasSize(1);
        assertThat(listed.path("note").asString()).contains(MAY_BE_OFF, "saved while versioning was off");

        deleteFile(KEY);
        listed = history(KEY);
        assertThat(listed.path("versions")).isEmpty();
        assertThat(listed.path("note").asString()).contains(MAY_BE_OFF, "empty");
        listed = done("list_object_versions", Map.of("prefix", "shared/"));
        assertThat(listed.path("versions")).isEmpty();
        assertThat(listed.path("note").asString()).contains(MAY_BE_OFF, "empty");
        assertThat(done("undelete_objects", Map.of("prefix", "shared/"))
                        .path("note")
                        .asString())
                .contains(MAY_BE_OFF);
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void aKeyWithoutSeeHistoryGetsNothing(boolean withKey) {
        filesWithHistory(withKey);
        String first = versionId(KEY, 1);
        answers.clear();
        use(mint(ownerId, McpScope.FULL));

        assertThat(allowed()).doesNotContain("HISTORY", "PURGE");
        assertThat(done("get_bucket_versioning", Map.of()).path("history").asString())
                .isEqualTo("NONE");
        refusesAllHistoryOf(KEY, first, DELETED);
        assertThat(answers)
                .allSatisfy(answer -> assertThat(answer).doesNotContain(first).doesNotContain(DELETED));

        useEveryPermission();
        assertThat(contentOf(KEY)).isEqualTo("two");
        assertThat(history(KEY).path("versions")).hasSize(2);
    }

    private void refusesAllHistoryOf(String key, String versionId, String deleted) {
        refused("list_object_versions", Map.of("key", key));
        refused("list_object_versions", Map.of("prefix", key.substring(0, key.indexOf('/') + 1), "recursive", true));
        for (String name : List.of(
                "read_object_version",
                "create_version_download_link",
                "get_object_version_metadata",
                "restore_object_version",
                "delete_object_version")) {
            refused(name, version(key, versionId));
        }
        refused("undelete_objects", Map.of("keys", List.of(deleted)));
        refused("undelete_objects", Map.of("prefix", deleted.substring(0, deleted.indexOf('/') + 1)));
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void aFolderLimitedKeyReachesTheHistoryOfItsFolderAlone(boolean withKey) {
        filesWithHistory(withKey);
        String outside = versionId(OUTSIDE, 1);
        answers.clear();
        var folder = McpTestAccess.scope(connectionId, container, "shared/");
        use(mintScoped(ownerId, everyPermission(), folder));

        String first = versionId(KEY, 1);
        assertThat(done("read_object_version", version(KEY, first))
                        .path("content")
                        .asString())
                .isEqualTo("one");
        refusesAllHistoryOf(OUTSIDE, outside, OUTSIDE_DELETED);
        String around = "shared/../" + OUTSIDE;
        for (String name : List.of(
                "read_object_version",
                "create_version_download_link",
                "get_object_version_metadata",
                "restore_object_version",
                "delete_object_version")) {
            refused(name, version(around, outside));
        }
        use(mintScoped(ownerId, everyPermission(), folder));
        // Above the folder only the way down to it shows.
        JsonNode top = done("list_object_versions", Map.of("prefix", ""));
        assertThat(top.path("versions")).isEmpty();
        assertThat(texts(top.path("folders"))).containsExactly("shared/");
        refused("list_object_versions", Map.of("prefix", "", "recursive", true));
        refused("undelete_objects", Map.of("prefix", ""));
        // All or nothing: a file outside the folder leaves the one inside deleted too.
        refused("undelete_objects", Map.of("keys", List.of(DELETED, OUTSIDE_DELETED)));
        assertThat(history(DELETED).path("versions").get(0).path("deleteMarker").asBoolean())
                .isTrue();
        assertThat(answers)
                .allSatisfy(answer -> assertThat(answer)
                        .doesNotContain(outside)
                        .doesNotContain(OUTSIDE_DELETED)
                        .doesNotContain(OUTSIDE));

        useEveryPermission();
        assertThat(history(OUTSIDE).path("versions")).hasSize(2);
        assertThat(contentOf(OUTSIDE)).isEqualTo("two");
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void aRecipientWithoutHistoryGetsNothing(boolean withKey) {
        filesWithHistory(withKey);
        String first = versionId(KEY, 1);
        share("FULL", "NONE");
        answers.clear();
        use(mint(recipientId, everyPermission()));

        assertThat(allowed()).contains("DELETE").doesNotContain("HISTORY", "PURGE");
        assertThat(done("get_bucket_versioning", Map.of()).path("history").asString())
                .isEqualTo("NONE");
        refusesAllHistoryOf(KEY, first, DELETED);
        assertThat(answers)
                .allSatisfy(answer -> assertThat(answer).doesNotContain(first).doesNotContain(DELETED));
    }

    @ParameterizedTest(name = WITH)
    @ValueSource(booleans = {true, false})
    void aRecipientWithSeeHistoryRestoresButNeverPurges(boolean withKey) {
        filesWithHistory(withKey);
        String outside = versionId(OUTSIDE, 1);
        share("FULL", "SEE");
        answers.clear();
        use(mint(recipientId, everyPermission()));

        assertThat(allowed()).contains("HISTORY").doesNotContain("PURGE");
        assertThat(done("get_bucket_versioning", Map.of()).path("history").asString())
                .isEqualTo("SEE");
        String first = versionId(KEY, 1);
        refused("delete_object_version", version(KEY, first));
        done("restore_object_version", version(KEY, first));
        assertThat(contentOf(KEY)).isEqualTo("one");
        assertThat(texts(done("undelete_objects", Map.of("prefix", "shared/")).path("restored")))
                .containsExactly(DELETED);
        refusesAllHistoryOf(OUTSIDE, outside, OUTSIDE_DELETED);
        assertThat(answers)
                .allSatisfy(answer -> assertThat(answer)
                        .doesNotContain(OUTSIDE)
                        .doesNotContain(OUTSIDE_DELETED)
                        .doesNotContain(URI.create(AzuriteSupport.ENDPOINT).getAuthority()));
    }

    @Test
    void aRecipientWithPurgeDeletesAnOldVersionInTheSharedFolderAlone() {
        filesWithHistory(true);
        String outside = versionId(OUTSIDE, 1);
        share("FULL", "PURGE");
        use(mint(recipientId, everyPermission()));

        done("delete_object_version", version(KEY, versionId(KEY, 1)));
        refused("delete_object_version", version(OUTSIDE, outside));

        assertThat(history(KEY).path("versions")).hasSize(1);
        useEveryPermission();
        assertThat(history(OUTSIDE).path("versions")).hasSize(2);
    }
}
