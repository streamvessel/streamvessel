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

    @Test
    void anExplicitCallersRowNamesItsKindAndToken() {
        StaticListableBeanFactory beans = new StaticListableBeanFactory();
        beans.addBean("rateLimiter", new McpRateLimiter(McpTestProperties.defaults()));
        beans.addBean("auditLogWriter", writer);
        beans.addBean("meterRegistry", new SimpleMeterRegistry());
        McpToolCallRecorder recorder = new McpToolCallRecorder(
                beans.getBeanProvider(McpRateLimiter.class),
                beans.getBeanProvider(AuditLogWriter.class),
                beans.getBeanProvider(MeterRegistry.class));
        UUID tokenId = UUID.randomUUID();
        McpTokenCaller caller = new McpTokenCaller(
                42L,
                McpScope.READ.filePermissions(),
                tokenId,
                TokenScopes.UNRESTRICTED,
                true,
                McpTokenKind.PERSONAL,
                McpAutomationPermission.NONE,
                "agent");

        String answer = recorder.recordedCall(caller, "read_object", Map.of("bucket", "photos"), () -> "done");

        assertThat(answer).isEqualTo("done");
        ArgumentCaptor<AuditLogEntry> row = ArgumentCaptor.forClass(AuditLogEntry.class);
        verify(writer).write(row.capture());
        assertThat(row.getValue().getCallerKind()).isEqualTo(CallerKind.MCP_TOKEN);
        assertThat(row.getValue().getTokenId()).isEqualTo(tokenId);
        assertThat(row.getValue().getUserId()).isEqualTo(42L);
        assertThat(row.getValue().getOutcome()).isEqualTo(AuditOutcome.OK);
    }
}
