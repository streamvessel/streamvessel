package com.streamvessel.be.mcp.resource;

import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpCompletions;
import com.streamvessel.be.mcp.McpStorageErrors;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.TextTypes;
import com.streamvessel.be.mcp.dto.McpConnection;
import com.streamvessel.be.mcp.sdk.McpToolCallRecorder;
import com.streamvessel.be.mcp.tool.ObjectReader;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageGateway;
import io.modelcontextprotocol.spec.McpSchema.BlobResourceContents;
import io.modelcontextprotocol.spec.McpSchema.CompleteRequest;
import io.modelcontextprotocol.spec.McpSchema.CompleteResult.CompleteCompletion;
import io.modelcontextprotocol.spec.McpSchema.ReadResourceRequest;
import io.modelcontextprotocol.spec.McpSchema.ReadResourceResult;
import io.modelcontextprotocol.spec.McpSchema.TextResourceContents;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.ai.mcp.annotation.McpComplete;
import org.springframework.ai.mcp.annotation.McpResource;
import org.springframework.stereotype.Component;
import org.springframework.web.util.UriUtils;

/**
 * One stored object, addressable as a resource so a host with a file picker can offer it directly
 * instead of making the model search for it with tools.
 *
 * The server has always advertised a {@code resources} capability and registered none. As with
 * prompts, withdrawing it is not available — {@code mcp-core} registers a request handler only for
 * an advertised capability, so un-advertising one turns a routine probe into a permanently leaked
 * connection.
 *
 * A resource handler is another entry point, not an exemption. It authorizes through
 * {@link McpCallContext} exactly as a tool does, so token scope, a connection's own
 * {@code bucketPath} and a share's grant all apply without being restated — and it runs through
 * {@link McpToolCallRecorder}, so a read leaves the same audit row, metric and rate-limit footprint
 * a tool call does. A resource read is not visible to the specification seam that wraps the tools,
 * so without that call it would have none of the three.
 */
@Component
@RequiredArgsConstructor
public class McpObjectResources {

    /**
     * The address of one object. {@code {connection}} takes a name or an id; {@code {key}} is
     * percent-encoded, because MCP's URI templates compile every variable to {@code ([^/]+)} and a
     * raw key with slashes would match nothing.
     *
     * Variables bind to the method parameters below <strong>by position</strong>, not by name, so
     * their order has to stay in step with this string.
     */
    public static final String TEMPLATE = "s3://{connection}/{bucket}/{key}";

    /** The action an audit row records for a read, spelled as a tool name would be. */
    private static final String ACTION = "resources/read";

    private final McpCallContext callContext;
    private final McpCompletions completions;
    private final McpToolCallRecorder recorder;
    private final S3Service s3Service;
    private final ObjectReader objectReader;

    @McpResource(
            uri = TEMPLATE,
            name = "storage-object",
            title = "Object in storage",
            description = "One object from a connected bucket. The key is percent-encoded, so "
                    + "'reports/q3.csv' is 'reports%2Fq3.csv'. Text comes back as text and anything "
                    + "else as base64; an object past the read ceiling is refused rather than "
                    + "truncated - use read_object or create_download_link for those.",
            mimeType = "application/octet-stream")
    public ReadResourceResult read(String connection, String bucket, String encodedKey, ReadResourceRequest request) {
        Long userId = callContext.requireOperations(Set.of(FileOperation.OPEN));
        McpConnection named = onlyConnectionNamed(connection);
        String key = decode(encodedKey);
        return recorder.recordedCall(
                ACTION,
                Map.of("connectionId", named.id().toString(), "bucket", bucket, "key", key),
                () -> McpStorageErrors.mapped(userId, named.id(), () -> {
                    StorageGateway gw = callContext.authorize(Set.of(FileOperation.OPEN), named.id(), bucket);
                    ObjectMeta meta = s3Service.getObjectMetadata(gw, bucket, key);
                    byte[] bytes = objectReader.readWhole(gw, bucket, key);
                    // The URI as asked for, not one rebuilt from the decoded key: re-encoding would
                    // answer under an address the caller did not use.
                    return contents(request.uri(), meta.contentType(), bytes);
                }));
    }

    /**
     * The connection this URI names, or a refusal that says which kind of wrong it is. Both answers
     * come from one listing: asking a second time to tell "none" from "several" would read the
     * account twice, from two snapshots that can disagree.
     */
    private McpConnection onlyConnectionNamed(String connection) {
        List<McpConnection> matches = completions.named(connection);
        if (matches.size() == 1) {
            return matches.getFirst();
        }
        throw new McpToolException(
                matches.isEmpty()
                        ? "No connection called '%s'. Call list_connections for the ones this token reaches."
                                .formatted(connection)
                        : ("More than one connection is named '%s'. Use its id from list_connections " + "instead.")
                                .formatted(connection));
    }

    /**
     * Percent-decoding per RFC 3986, not form-decoding. {@code URLDecoder} maps a bare {@code +} to
     * a space, and {@code +} is legal unencoded in a path segment — so a client that encoded
     * correctly would be handed a different object under the name it asked for.
     *
     * A half-typed escape is a refusal rather than the JDK's own message: a picker sends
     * {@code reports%} and {@code reports%2} on the way to {@code reports%2F}.
     */
    private static String decode(String encoded) {
        try {
            return UriUtils.decode(encoded, StandardCharsets.UTF_8);
        } catch (IllegalArgumentException e) {
            throw new McpToolException(("'%s' is not a usable key: a %% in a resource URI starts a "
                            + "percent-escape and this one is incomplete. Encode the key, so 'a/b.txt' is "
                            + "'a%%2Fb.txt'.")
                    .formatted(encoded));
        }
    }

    /** The address one object answers to. */
    public static String uriFor(String connection, String bucket, String key) {
        return "s3://%s/%s/%s".formatted(connection, bucket, encode(key));
    }

    private static String encode(String key) {
        return UriUtils.encodePathSegment(key, StandardCharsets.UTF_8);
    }

    /**
     * Text as text, everything else as base64. A blob is roughly a third bigger than the bytes it
     * carries, which the read ceiling is not adjusted for: the ceiling is about what the caller can
     * afford to receive, and it is the encoded form that arrives.
     */
    private static ReadResourceResult contents(String uri, String contentType, byte[] bytes) {
        if (TextTypes.isTextual(contentType)) {
            return new ReadResourceResult(
                    List.of(new TextResourceContents(uri, contentType, new String(bytes, StandardCharsets.UTF_8))));
        }
        return new ReadResourceResult(List.of(
                new BlobResourceContents(uri, contentType, Base64.getEncoder().encodeToString(bytes))));
    }

    @McpComplete(uri = TEMPLATE)
    public CompleteCompletion complete(CompleteRequest request) {
        if ("key".equals(request.argument().name())) {
            return completions.budgeted(() -> keysUnder(request));
        }
        return completions.standard(request);
    }

    /**
     * Keys the caller could mean, listed from what they have typed so far. Unlike every other
     * completion here this reaches the provider — one bounded {@code ListObjectsV2} whose prefix is
     * the typed text, so the request narrows as the caller types rather than paging a whole bucket.
     * It is what makes a picker usable at all; without it the caller has to know the key before they
     * can ask for it.
     *
     * One more than the answer carries, so a prefix with more objects than fit is reported as
     * having more rather than as the whole of it.
     *
     * Answers nothing rather than failing: a completion that raised a storage error would turn a
     * typo in a bucket name into a red box in someone's file picker. Nothing it swallows can add a
     * value — an out-of-grant prefix is refused by the gateway before any key is returned.
     */
    private CompleteCompletion keysUnder(CompleteRequest request) {
        String bucket = McpCompletions.argument(request, "bucket");
        McpConnection connection = completions
                .resolve(McpCompletions.argument(request, "connection"))
                .orElse(null);
        if (connection == null || bucket == null || bucket.isBlank()) {
            return McpCompletions.nothing();
        }
        try {
            String prefix = decode(request.argument().value());
            StorageGateway gw = callContext.authorize(Set.of(FileOperation.LIST), connection.id(), bucket);
            // No second filter: the provider already narrowed by this prefix, and re-filtering the
            // encoded form against the raw typed text drops every key whose encoding differs from
            // what was typed.
            return completions.page(
                    gw.listPage(bucket, prefix, null, McpCompletions.MAX_VALUES + 1, null).objects().stream()
                            .map(object -> encode(object.getKey())));
        } catch (RuntimeException e) {
            return McpCompletions.nothing();
        }
    }
}
