package com.streamvessel.be.mcp.sdk;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import com.streamvessel.be.mcp.McpRateLimiter;
import com.streamvessel.be.mcp.McpTestProperties;
import com.streamvessel.be.mcp.audit.AuditLogEntry;
import com.streamvessel.be.mcp.audit.AuditLogWriter;
import com.streamvessel.be.mcp.audit.AuditOutcome;
import com.streamvessel.be.mcp.audit.CallerKind;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenKind;
import com.streamvessel.be.mcp.token.TokenScopes;
import com.streamvessel.be.mcp.transport.McpTokenCaller;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.support.StaticListableBeanFactory;

class McpToolCallRecorderTest {

    private final AuditLogWriter writer = mock(AuditLogWriter.class);

    private McpToolCallRecorder recorder() {
        StaticListableBeanFactory beans = new StaticListableBeanFactory();
        beans.addBean("rateLimiter", new McpRateLimiter(McpTestProperties.defaults()));
        beans.addBean("auditLogWriter", writer);
        beans.addBean("meterRegistry", new SimpleMeterRegistry());
        return new McpToolCallRecorder(
                beans.getBeanProvider(McpRateLimiter.class),
                beans.getBeanProvider(AuditLogWriter.class),
                beans.getBeanProvider(MeterRegistry.class));
    }

    private static McpTokenCaller caller(UUID tokenId) {
        return new McpTokenCaller(
                42L,
                McpScope.READ.filePermissions(),
                tokenId,
                TokenScopes.UNRESTRICTED,
                true,
                McpTokenKind.PERSONAL,
                McpAutomationPermission.NONE,
                "agent");
    }

    private AuditLogEntry writtenRow() {
        ArgumentCaptor<AuditLogEntry> row = ArgumentCaptor.forClass(AuditLogEntry.class);
        verify(writer).write(row.capture());
        return row.getValue();
    }

    @Test
    void anExplicitCallersRowNamesItsKindAndToken() {
        McpToolCallRecorder recorder = recorder();
        UUID tokenId = UUID.randomUUID();
        McpTokenCaller caller = caller(tokenId);

        String answer = recorder.recordedCall(caller, "read_object", Map.of("bucket", "photos"), () -> "done");

        assertThat(answer).isEqualTo("done");
        ArgumentCaptor<AuditLogEntry> row = ArgumentCaptor.forClass(AuditLogEntry.class);
        verify(writer).write(row.capture());
        assertThat(row.getValue().getCallerKind()).isEqualTo(CallerKind.MCP_TOKEN);
        assertThat(row.getValue().getTokenId()).isEqualTo(tokenId);
        assertThat(row.getValue().getUserId()).isEqualTo(42L);
        assertThat(row.getValue().getOutcome()).isEqualTo(AuditOutcome.OK);
    }

    @Test
    void aTwoConnectionCompareRecordsBothSidesInTheAuditRow() {
        UUID from = UUID.randomUUID();
        UUID to = UUID.randomUUID();

        recorder()
                .recordedCall(
                        caller(UUID.randomUUID()),
                        "compare_objects",
                        Map.of(
                                "connectionId", from.toString(),
                                "bucket", "cfg",
                                "key", "config.yaml",
                                "toConnectionId", to.toString(),
                                "toBucket", "cfg-backup",
                                "toVersionId", "v2"),
                        () -> "done");

        AuditLogEntry row = writtenRow();
        assertThat(row.getConnectionId()).isEqualTo(from);
        assertThat(row.getBucket()).isEqualTo("cfg");
        assertThat(row.getObjectKey()).isEqualTo("config.yaml");
        assertThat(row.getTarget()).isEqualTo(to + "/cfg-backup/config.yaml@v2");
    }

    @Test
    void aCompareOfAVersionOnOneConnectionRecordsTheToSideFromTheFromSide() {
        UUID connection = UUID.randomUUID();

        recorder()
                .recordedCall(
                        caller(UUID.randomUUID()),
                        "compare_objects",
                        Map.of(
                                "connectionId", connection.toString(),
                                "bucket", "cfg",
                                "key", "config.yaml",
                                "versionId", "v1",
                                "toVersionId", "v2"),
                        () -> "done");

        assertThat(writtenRow().getTarget()).isEqualTo(connection + "/cfg/config.yaml@v2 (from @v1)");
    }

    @Test
    void aVersionComparedWithTheCurrentFileNamesThatFileAsItsTarget() {
        UUID connection = UUID.randomUUID();

        recorder()
                .recordedCall(
                        caller(UUID.randomUUID()),
                        "compare_objects",
                        Map.of(
                                "connectionId",
                                connection.toString(),
                                "bucket",
                                "cfg",
                                "key",
                                "config.yaml",
                                "versionId",
                                "v1"),
                        () -> "done");

        assertThat(writtenRow().getTarget()).isEqualTo(connection + "/cfg/config.yaml (from @v1)");
    }

    @Test
    void aCallWithoutAToSideKeepsItsTarget() {
        recorder()
                .recordedCall(
                        caller(UUID.randomUUID()),
                        "copy_object",
                        Map.of("sourceBucket", "a", "sourceKey", "x", "destinationBucket", "b", "destinationKey", "y"),
                        () -> "done");

        assertThat(writtenRow().getTarget()).isEqualTo("b/y");
    }
}
