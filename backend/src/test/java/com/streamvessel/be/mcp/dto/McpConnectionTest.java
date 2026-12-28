package com.streamvessel.be.mcp.dto;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.reflect.RecordComponent;
import java.util.Arrays;
import org.junit.jupiter.api.Test;

/** No MCP result type may carry a credential field — Spring AI serializes tool returns verbatim. */
class McpConnectionTest {

    @Test
    void theConnectionDtoExposesNoCredentialFields() {
        assertThat(Arrays.stream(McpConnection.class.getRecordComponents()).map(RecordComponent::getName))
                .doesNotContain("accessKey", "secretKey", "salt");
    }
}
