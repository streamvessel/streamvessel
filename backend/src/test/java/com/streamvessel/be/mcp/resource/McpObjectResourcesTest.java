package com.streamvessel.be.mcp.resource;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpCompletions;
import com.streamvessel.be.mcp.McpProperties;
import com.streamvessel.be.mcp.McpTestProperties;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.dto.McpConnection;
import com.streamvessel.be.mcp.sdk.McpToolCallRecorder;
import com.streamvessel.be.mcp.tool.McpConnectionTools;
import com.streamvessel.be.mcp.tool.ObjectReader;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.storage.StorageGateway;
import io.modelcontextprotocol.spec.McpSchema.CompleteRequest;
import io.modelcontextprotocol.spec.McpSchema.CompleteRequest.CompleteArgument;
import io.modelcontextprotocol.spec.McpSchema.CompleteRequest.CompleteContext;
import io.modelcontextprotocol.spec.McpSchema.ReadResourceRequest;
import io.modelcontextprotocol.spec.McpSchema.ResourceReference;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** The refusals and the budget on the resource path, which the e2e tier should not have to pay for. */
class McpObjectResourcesTest {

    private final McpConnectionTools connectionTools = mock(McpConnectionTools.class);
    private final McpCallContext callContext = mock(McpCallContext.class);
    private final McpToolCallRecorder recorder = mock(McpToolCallRecorder.class);
    private final S3Service s3Service = mock(S3Service.class);
    private final ObjectReader objectReader = mock(ObjectReader.class);
    private final StorageGateway gateway = mock(StorageGateway.class);

    private final UUID tokenId = UUID.randomUUID();

    private McpObjectResources resourcesWith(McpProperties properties) {
        return new McpObjectResources(
                callContext,
                new McpCompletions(connectionTools, callContext, properties),
                recorder,
                s3Service,
                objectReader);
    }

    private final McpObjectResources resources = resourcesWith(McpTestProperties.defaults());

    /** Names are neither unique nor mandatory, so an ambiguous one is refused rather than guessed —
     *  addressing the wrong account's bucket is worse than being asked for the id. */
    @Test
    void aNameSharedByTwoConnectionsIsRefusedWithTheAdviceThatFixesIt() {
        when(connectionTools.listConnections()).thenReturn(List.of(connection("twin"), connection("twin")));

        assertThatThrownBy(() -> resources.read("twin", "b", "a.txt", request("s3://twin/b/a.txt")))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("More than one connection is named")
                .hasMessageContaining("id");

        verify(recorder, never()).recordedCall(any(), any(), any());
    }

    @Test
    void aNameNothingAnswersToIsRefusedAsMissingRatherThanAsAmbiguous() {
        when(connectionTools.listConnections()).thenReturn(List.of(connection("other")));

        assertThatThrownBy(() -> resources.read("nope", "b", "a.txt", request("s3://nope/b/a.txt")))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("No connection called");
    }

    /** A picker sends 'reports%' and 'reports%2' on the way to 'reports%2F'; the JDK's own text
     *  would reach the model instead of a curated refusal. */
    @Test
    void aHalfTypedEscapeIsRefusedBeforeAnythingIsRead() {
        when(connectionTools.listConnections()).thenReturn(List.of(connection("store")));

        assertThatThrownBy(() -> resources.read("store", "b", "reports%", request("s3://store/b/reports%")))
                .isInstanceOf(McpToolException.class)
                .hasMessageContaining("incomplete");

        verify(recorder, never()).recordedCall(any(), any(), any());
    }

    // --- the key completion ------------------------------------------------------------------

    /** The one completion here that reaches the provider, so the one where the ceiling matters. */
    @Test
    void aTokenOverItsRateCeilingCompletesToNothingRatherThanListingAgain() {
        McpObjectResources limited = resourcesWith(McpTestProperties.rate(1, 1, 4, Duration.ofMinutes(10)));
        when(callContext.tokenId()).thenReturn(tokenId);
        when(connectionTools.listConnections()).thenReturn(List.of(connection("store")));
        when(callContext.authorize(any(), any(), any())).thenReturn(gateway);
        when(gateway.listPage(any(), any(), any(), anyInt(), any()))
                .thenReturn(new com.streamvessel.be.service.storage.ObjectPage(List.of(), List.of(), null));

        assertThat(limited.complete(keyCompletion("store", "b", "")).values()).isEmpty();
        limited.complete(keyCompletion("store", "b", ""));

        verify(gateway).listPage(any(), any(), any(), anyInt(), any());
    }

    /**
     * A storage failure must not surface: a typo in a bucket name would become a red box in a file
     * picker. It can only remove values, never add them — the gateway refuses an out-of-grant prefix
     * before it returns a key.
     */
    @Test
    void aFailureListingKeysAnswersNothingRatherThanRaising() {
        when(callContext.tokenId()).thenReturn(tokenId);
        when(connectionTools.listConnections()).thenReturn(List.of(connection("store")));
        when(callContext.authorize(any(), any(), any())).thenThrow(new IllegalStateException("no such bucket"));

        assertThat(resources.complete(keyCompletion("store", "nope", "")).values())
                .isEmpty();
    }

    @Test
    void completingAKeyWithoutABucketChosenAsksTheProviderNothing() {
        when(callContext.tokenId()).thenReturn(tokenId);
        when(connectionTools.listConnections()).thenReturn(List.of(connection("store")));

        assertThat(resources.complete(keyCompletion("store", null, "")).values())
                .isEmpty();

        verify(callContext, never()).authorize(any(), any(), any());
    }

    private static CompleteRequest keyCompletion(String connection, String bucket, String typed) {
        Map<String, String> context =
                bucket == null ? Map.of("connection", connection) : Map.of("connection", connection, "bucket", bucket);
        return new CompleteRequest(
                new ResourceReference(McpObjectResources.TEMPLATE),
                new CompleteArgument("key", typed),
                null,
                new CompleteContext(context));
    }

    private static ReadResourceRequest request(String uri) {
        return new ReadResourceRequest(uri);
    }

    private static McpConnection connection(String name) {
        return new McpConnection(
                UUID.randomUUID(), name, "s3", "https://s3.invalid", null, true, null, List.of("LIST", "OPEN"), null);
    }
}
