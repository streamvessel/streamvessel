package com.streamvessel.be.mcp.tool;

import com.streamvessel.be.controller.dto.BucketSizeChunkDto;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpStorageErrors;
import com.streamvessel.be.mcp.ToolCaller;
import com.streamvessel.be.mcp.dto.McpBucketSize;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Set;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.McpToolParam;
import org.springframework.stereotype.Component;

/**
 * The Maintenance page's bucket-size chunk, over MCP. {@code S3Service#measureBucketChunk} does the
 * counting — a bounded, resumable walk under one prefix — this class only resolves the gateway and
 * shapes the answer for a model.
 *
 * <p>Share-aware, deliberately not owner-only: modelled on {@code McpMultipartTools#listMultipartUploads}
 * rather than on {@code McpExposureTools}, because a count can be narrowed to a grant's prefix the
 * way CloudWatch's whole-bucket figure cannot. {@link McpCallContext#authorize(Set, UUID, String)}
 * hands back a gateway already confined to what the caller's grant covers, so a scoped or shared
 * caller's count reflects only what they can see — the same answer the device path and the REST
 * {@code /object/bucket/size} endpoint give. There is deliberately no MCP tool for the CloudWatch
 * reading ({@code readBucketMetrics}): that endpoint is owner-only and stays REST-only, because
 * CloudWatch reports a whole-bucket figure that cannot be narrowed to a prefix grant.
 */
@Component
@ConditionalOnSwitch(FeatureSwitch.MAINTENANCE)
@RequiredArgsConstructor
public class McpSizeTools {

    private final McpCallContext callContext;
    private final S3Service s3Service;

    @McpTool(
            name = "measure_bucket",
            description = "Counts a bounded piece of a bucket and hands back a position to "
                    + "continue from. To total the bucket, call this again with that position as "
                    + "continuationToken, and keep going until no position comes back - that is the "
                    + "end of the bucket, however few objects the last chunk counted. A true "
                    + "restarted means the position you gave was refused: drop whatever you had "
                    + "accumulated from earlier calls, because the count began again from the "
                    + "start. The numbers cover only what this connection's grant can see, never "
                    + "more. This counts current objects only - it does not include old versions, "
                    + "delete markers, or the parts of an unfinished multipart upload.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Measure a bucket",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpBucketSize measureBucket(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Key prefix to count under. Empty counts the whole bucket.", required = false)
                    String prefix,
            @McpToolParam(
                            description = "nextToken from a previous call, to keep counting from "
                                    + "where it left off. Omit to start from the beginning.",
                            required = false)
                    String continuationToken) {
        return measureBucket(callContext.caller(), connectionId, bucket, prefix, continuationToken);
    }

    /** {@link #measureBucket} for a caller passed explicitly. */
    public McpBucketSize measureBucket(
            ToolCaller caller, UUID connectionId, String bucket, String prefix, String continuationToken) {
        Long userId = callContext.requireOperations(caller, Set.of(FileOperation.LIST));
        String under = prefix == null ? "" : prefix;
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, Set.of(FileOperation.LIST), connectionId, bucket);
            return toMcp(s3Service.measureBucketChunk(gw, bucket, under, continuationToken));
        });
    }

    private static McpBucketSize toMcp(BucketSizeChunkDto chunk) {
        return new McpBucketSize(
                chunk.bucket(), chunk.bytes(), chunk.objects(), chunk.nextToken(), chunk.restarted(), note(chunk));
    }

    /** Never claims the total, whether or not more is left: relayed verbatim, it must read as
     *  "counted so far", never as a bound in either direction. */
    private static String note(BucketSizeChunkDto chunk) {
        String counted =
                "%d object(s) counted this chunk, totalling %d byte(s)".formatted(chunk.objects(), chunk.bytes());
        if (chunk.restarted()) {
            return counted + " - the continuation token given was refused, so counting started over "
                    + "from the beginning; drop any total accumulated from earlier calls and start "
                    + "again from this chunk.";
        }
        return chunk.nextToken() == null
                ? counted + ". No token came back: the bucket, or this prefix, is fully counted."
                : counted + " so far. Call again with nextToken as continuationToken to keep counting.";
    }
}
