package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.mcp.audit.AuditLogEntry;
import com.streamvessel.be.mcp.audit.AuditLogRepository;
import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.spec.McpSchema;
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
 * compare_objects over the real MCP transport: two files on two connections, recorded with both
 * sides in the audit row, and an old version against the current file, which needs See history.
 */
class McpCompareToolsE2ETest extends AbstractMcpToolE2ETest {

    private static final String OWNER = "mcp-compare-owner@test.com";
    private static final String KEY = "app.yaml";

    @Autowired
    private AuditLogRepository auditLogRepository;

    private String bucket;
    private Long ownerId;
    private UUID first;
    private UUID second;

    @BeforeEach
    void seed(TestInfo test) {
        bucket = "mcp-compare-" + Integer.toHexString(test.getDisplayName().hashCode());
        freshBucket(bucket);
        adminS3()
                .putBucketVersioning(versioning -> versioning
                        .bucket(bucket)
                        .versioningConfiguration(status -> status.status(BucketVersioningStatus.ENABLED)));
        ownerId = seedUser(OWNER);
        first = seedConnection(ownerId, "staging");
        second = seedConnection(ownerId, "production");
        put(bucket, KEY, "name: web\nport: 80\n", "text/yaml");
        put(bucket, KEY, "name: web\nport: 8080\n", "text/yaml");
        put(bucket, "prod.yaml", "name: web\nport: 443\n", "application/octet-stream");
    }

    private String key(FilePermission... permissions) {
        return mint(ownerId, FilePermissions.of(permissions));
    }

    @Test
    void twoFilesOnTwoConnectionsAnswerADiffAndTheAuditRowRecordsBothSides() {
        try (McpSyncClient client = connect(key(FilePermission.OPEN))) {
            client.initialize();

            JsonNode answer = jsonOf(call(
                    client,
                    "compare_objects",
                    Map.of(
                            "connectionId",
                            first.toString(),
                            "bucket",
                            bucket,
                            "key",
                            KEY,
                            "toConnectionId",
                            second.toString(),
                            "toKey",
                            "prod.yaml")));

            assertThat(answer.path("comparable").asBoolean()).isTrue();
            assertThat(answer.path("identical").asBoolean()).isFalse();
            assertThat(answer.path("diff").asString())
                    .contains("--- staging: " + bucket + "/" + KEY)
                    .contains("+++ production: " + bucket + "/prod.yaml")
                    .contains("-port: 8080", "+port: 443");
            assertThat(answer.path("summary").path("hunks").asInt()).isEqualTo(1);
        }

        List<AuditLogEntry> rows = auditLogRepository.findAll().stream()
                .filter(row -> "compare_objects".equals(row.getAction()))
                .filter(row -> first.equals(row.getConnectionId()))
                .toList();
        assertThat(rows).singleElement().satisfies(row -> {
            assertThat(row.getObjectKey()).isEqualTo(KEY);
            assertThat(row.getTarget()).isEqualTo(second + "/" + bucket + "/prod.yaml");
        });
    }

    @Test
    void anOldVersionComparesAgainstTheCurrentFileWithSeeHistory() {
        try (McpSyncClient client = connect(key(FilePermission.LIST, FilePermission.OPEN, FilePermission.HISTORY))) {
            client.initialize();
            JsonNode history = jsonOf(call(
                    client,
                    "list_object_versions",
                    Map.of("connectionId", first.toString(), "bucket", bucket, "key", KEY)));
            String oldest = history.path("versions").get(1).path("versionId").asString();

            JsonNode answer = jsonOf(call(
                    client,
                    "compare_objects",
                    Map.of("connectionId", first.toString(), "bucket", bucket, "key", KEY, "versionId", oldest)));

            assertThat(answer.path("from").path("versionId").asString()).isEqualTo(oldest);
            assertThat(answer.path("diff").asString()).contains("-port: 80", "+port: 8080");
        }
    }

    @Test
    void aKeyWithoutSeeHistoryIsRefusedAVersion() {
        try (McpSyncClient client = connect(key(FilePermission.OPEN))) {
            client.initialize();

            McpSchema.CallToolResult refused = call(
                    client,
                    "compare_objects",
                    Map.of("connectionId", first.toString(), "bucket", bucket, "key", KEY, "versionId", "v1"));

            assertThat(refused.isError()).isTrue();
            assertThat(textOf(refused)).contains("See history");
        }
    }

    @Test
    void aMissingToSideFileSaysTo() {
        try (McpSyncClient client = connect(key(FilePermission.OPEN))) {
            client.initialize();

            McpSchema.CallToolResult refused = call(
                    client,
                    "compare_objects",
                    Map.of("connectionId", first.toString(), "bucket", bucket, "key", KEY, "toKey", "gone.yaml"));

            assertThat(refused.isError()).isTrue();
            assertThat(textOf(refused)).startsWith("to: There is no file at");
        }
    }
}
