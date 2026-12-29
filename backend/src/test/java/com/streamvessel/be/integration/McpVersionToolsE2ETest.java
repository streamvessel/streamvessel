package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.activity.ConnectionActivityAction;
import com.streamvessel.be.activity.ConnectionActivityRecorder;
import com.streamvessel.be.activity.ConnectionActor;
import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpScope;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInfo;
import org.springframework.beans.factory.annotation.Autowired;
import software.amazon.awssdk.services.s3.model.BucketVersioningStatus;
import tools.jackson.databind.JsonNode;

/**
 * The version tools over the real MCP transport, on a versioned bucket: an AI app key with See
 * history and Purge history lists a file's history, restores and undeletes, deletes a version
 * forever, and finds each change in the connection's activity under its own name. mcp:full reaches none
 * of it, and a recipient's key cannot read the activity.
 */
class McpVersionToolsE2ETest extends AbstractMcpToolE2ETest {

    private static final String OWNER = "mcp-versions-owner@test.com";
    private static final String RECIPIENT = "mcp-versions-recipient@test.com";
    private static final String KEY = "notes.txt";

    @Autowired
    private ConnectionActivityRecorder activityRecorder;

    /** A bucket per test: emptying a versioned bucket only adds delete markers. */
    private String bucket;

    private Long ownerId;
    private UUID connectionId;

    @BeforeEach
    void seed(TestInfo test) {
        bucket = "mcp-versions-" + Integer.toHexString(test.getDisplayName().hashCode());
        freshBucket(bucket);
        adminS3()
                .putBucketVersioning(
                        b -> b.bucket(bucket).versioningConfiguration(v -> v.status(BucketVersioningStatus.ENABLED)));
        ownerId = seedUser(OWNER);
        connectionId = seedConnection(ownerId, "mcp-versions");
        for (String text : new String[] {"one", "two", "three"}) {
            put(bucket, KEY, text);
        }
    }

    private String everyPermission() {
        return mint(ownerId, FilePermissions.of(FilePermission.values()));
    }

    private JsonNode versions(McpSyncClient client) {
        return jsonOf(call(
                client,
                "list_object_versions",
                Map.of("connectionId", connectionId.toString(), "bucket", bucket, "key", KEY)));
    }

    private JsonNode activity(McpSyncClient client, Long before) {
        Map<String, Object> arguments = new java.util.HashMap<>(Map.of("connectionId", connectionId.toString()));
        if (before != null) {
            arguments.put("before", before);
        }
        return jsonOf(call(client, "list_connection_activity", arguments));
    }

    @Test
    void aKeyWithSeeHistoryListsAFilesVersionsNewestFirstAndReadsAnOldOne() {
        try (McpSyncClient client = connect(everyPermission())) {
            client.initialize();

            JsonNode history = versions(client);

            assertThat(history.path("versions")).hasSize(3);
            assertThat(history.path("versions").get(0).path("latest").asBoolean())
                    .isTrue();
            String first = history.path("versions").get(2).path("versionId").asString();
            JsonNode read = jsonOf(call(
                    client,
                    "read_object_version",
                    Map.of("connectionId", connectionId.toString(), "bucket", bucket, "key", KEY, "versionId", first)));
            assertThat(read.path("content").asString()).isEqualTo("one");
        }
    }

    @Test
    void aKeyRestoresAnOldVersionAndTheActivityNamesTheApp() {
        try (McpSyncClient client = connect(everyPermission())) {
            client.initialize();
            JsonNode history = versions(client);
            String current = history.path("versions").get(0).path("versionId").asString();
            String first = history.path("versions").get(2).path("versionId").asString();

            JsonNode restored = jsonOf(call(
                    client,
                    "restore_object_version",
                    Map.of(
                            "connectionId", connectionId.toString(),
                            "bucket", bucket,
                            "key", KEY,
                            "versionId", first,
                            "expectedCurrentVersionId", current)));

            assertThat(restored.path("replacedVersionId").asString()).isEqualTo(current);
            assertThat(bodyOf(bucket, KEY)).isEqualTo("one");
            assertThat(versions(client).path("versions")).hasSize(4);
            JsonNode newest = activity(client, null).path("entries").get(0);
            assertThat(newest.path("action").asString()).isEqualTo("RESTORE");
            assertThat(newest.path("throughAiApp").asBoolean()).isTrue();
            assertThat(newest.path("aiAppName").asString()).isEqualTo("e2e");
            assertThat(newest.path("versionId").asString()).isEqualTo(first);
        }
    }

    @Test
    void aKeyUndeletesADeletedFile() {
        adminS3().deleteObject(b -> b.bucket(bucket).key(KEY));
        try (McpSyncClient client = connect(everyPermission())) {
            client.initialize();

            JsonNode result = jsonOf(call(
                    client,
                    "undelete_objects",
                    Map.of("connectionId", connectionId.toString(), "bucket", bucket, "keys", List.of(KEY))));

            assertThat(result.path("restored").get(0).asString()).isEqualTo(KEY);
            assertThat(bodyOf(bucket, KEY)).isEqualTo("three");
        }
    }

    @Test
    void aPurgeHistoryKeyDeletesAnOldVersionForGoodAndTheActivityRecordsIt() {
        try (McpSyncClient client = connect(everyPermission())) {
            client.initialize();
            String first =
                    versions(client).path("versions").get(2).path("versionId").asString();

            jsonOf(call(
                    client,
                    "delete_object_version",
                    Map.of("connectionId", connectionId.toString(), "bucket", bucket, "key", KEY, "versionId", first)));

            assertThat(versions(client).path("versions")).hasSize(2);
            JsonNode newest = activity(client, null).path("entries").get(0);
            assertThat(newest.path("action").asString()).isEqualTo("PURGE");
            assertThat(newest.path("outcome").asString()).isEqualTo("COMPLETED");
            assertThat(newest.path("versionId").asString()).isEqualTo(first);
        }
    }

    @Test
    void mcpFullDoesNotSeeOrPurgeHistory() {
        try (McpSyncClient client = connect(mint(ownerId, McpScope.FULL))) {
            client.initialize();

            McpSchema.CallToolResult listed = call(
                    client,
                    "list_object_versions",
                    Map.of("connectionId", connectionId.toString(), "bucket", bucket, "key", KEY));
            McpSchema.CallToolResult purged = call(
                    client,
                    "delete_object_version",
                    Map.of("connectionId", connectionId.toString(), "bucket", bucket, "key", KEY, "versionId", "v"));

            assertThat(listed.isError()).isTrue();
            assertThat(textOf(listed)).contains("See history");
            assertThat(purged.isError()).isTrue();
            assertThat(textOf(purged)).contains("Purge history");
        }
        assertThat(adminS3().listObjectVersions(b -> b.bucket(bucket)).versions())
                .hasSize(3);
    }

    @Test
    void anOwnersKeyListsActivityNewestFirstAndPages() {
        ConnectionActor owner = ConnectionActor.owner(connectionId, ownerId);
        for (int row = 0; row < 55; row++) {
            activityRecorder.recordDone(
                    owner, ConnectionActivityAction.UNDELETE, bucket, "file-" + row + ".txt", null, null);
        }
        try (McpSyncClient client =
                connect(mint(ownerId, FilePermissions.of(FilePermission.LIST, FilePermission.HISTORY)))) {
            client.initialize();

            JsonNode first = activity(client, null);
            JsonNode second = activity(client, first.path("nextBefore").asLong());

            assertThat(first.path("entries")).hasSize(50);
            assertThat(first.path("entries").get(0).path("key").asString()).isEqualTo("file-54.txt");
            assertThat(second.path("entries")).hasSize(5);
            assertThat(second.path("entries").get(4).path("key").asString()).isEqualTo("file-0.txt");
            assertThat(second.path("nextBefore").isNull()
                            || second.path("nextBefore").isMissingNode())
                    .isTrue();
            List<String> keys = new ArrayList<>();
            first.path("entries").forEach(entry -> keys.add(entry.path("key").asString()));
            second.path("entries").forEach(entry -> keys.add(entry.path("key").asString()));
            assertThat(keys).doesNotHaveDuplicates().hasSize(55);
        }
    }

    @Test
    void aRecipientsKeyCannotReadTheConnectionsActivity() {
        Long recipientId = seedUser(RECIPIENT);
        shareAndAccept(login(OWNER), connectionId, bucket, RECIPIENT, login(RECIPIENT), "FULL", "PURGE");
        try (McpSyncClient client = connect(mint(recipientId, FilePermissions.of(FilePermission.values())))) {
            client.initialize();

            McpSchema.CallToolResult refused =
                    call(client, "list_connection_activity", Map.of("connectionId", connectionId.toString()));

            assertThat(refused.isError()).isTrue();
            assertThat(textOf(refused)).contains("Only the connection's owner can read its activity");
        }
    }
}
