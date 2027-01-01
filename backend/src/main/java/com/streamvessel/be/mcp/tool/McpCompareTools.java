package com.streamvessel.be.mcp.tool;

import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpProperties;
import com.streamvessel.be.mcp.McpStorageErrors;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.ToolCaller;
import com.streamvessel.be.mcp.dto.McpComparedFile;
import com.streamvessel.be.mcp.dto.McpComparisonSummary;
import com.streamvessel.be.mcp.dto.McpObjectComparison;
import com.streamvessel.be.service.comparison.ComparedObject;
import com.streamvessel.be.service.comparison.ComparisonSettings;
import com.streamvessel.be.service.comparison.DiffPoolFullException;
import com.streamvessel.be.service.comparison.ObjectChangingException;
import com.streamvessel.be.service.comparison.ObjectComparison;
import com.streamvessel.be.service.comparison.ObjectComparisonService;
import com.streamvessel.be.service.comparison.TextDiffResult;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;
import lombok.extern.slf4j.Slf4j;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.McpToolParam;
import org.springframework.stereotype.Component;

/**
 * {@code compare_objects}: what changed between two files, or a file and an old version of it,
 * without reading either whole into the conversation. Each side is authorized on its own
 * connection, as {@code read_object} or {@code read_object_version} would authorize it. See
 * docs/design-notes/mcp-server.md, Comparing files.
 */
@Slf4j
@Component
public class McpCompareTools {

    private static final Set<FileOperation> OPENING = Set.of(FileOperation.OPEN);
    private static final Set<FileOperation> OPENING_VERSION = Set.of(FileOperation.OPEN, FileOperation.HISTORY);

    private static final int DEFAULT_CONTEXT = 3;
    private static final int MAX_CONTEXT = 20;

    private static final String DIFF_POOL_FULL = "The server is comparing too many files at once and this call was "
            + "refused. Wait a few seconds and retry; repeating immediately may be refused again.";

    private static final String CHANGING = "The file changed while it was being read, and again on a second read, so "
            + "there is no one revision to compare. Try again once it stops changing.";

    private final McpCallContext callContext;
    private final ObjectComparisonService objectComparisonService;
    private final McpProperties.Read readLimits;

    public McpCompareTools(
            McpCallContext callContext, ObjectComparisonService objectComparisonService, McpProperties properties) {
        this.callContext = callContext;
        this.objectComparisonService = objectComparisonService;
        this.readLimits = properties.read();
    }

    /** One side of the call, as its arguments name it. */
    record Side(String name, UUID connectionId, String bucket, String key, String versionId) {

        Set<FileOperation> operations() {
            return versionId == null ? OPENING : OPENING_VERSION;
        }

        String path() {
            return bucket + "/" + key + (versionId == null ? "" : "@" + versionId);
        }

        boolean namesSameFileAs(Side other) {
            return connectionId.equals(other.connectionId)
                    && bucket.equals(other.bucket)
                    && key.equals(other.key)
                    && Objects.equals(versionId, other.versionId);
        }
    }

    @McpTool(
            name = "compare_objects",
            description = "Compares two files and answers a unified diff, rather than reading both: "
                    + "two files on one connection or two, an old version against the current file "
                    + "(versionId alone), or two versions. Each to* argument defaults to the from "
                    + "side's. Text only, UTF-8; each side is read up to the same size cap as read_object, "
                    + "and a side over it answers TOO_LARGE. identical is decided by the bytes; sameEtag "
                    + "is reported as a fact only, since equal ETags do not prove equal content. When "
                    + "the diff is too long, whole hunks are left out from the end and hunksShown says "
                    + "how many are in. Needs Open files on both sides, and See history on a side that "
                    + "names a versionId.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Compare two files",
                            readOnlyHint = true,
                            destructiveHint = false,
                            idempotentHint = true,
                            openWorldHint = false))
    public McpObjectComparison compareObjects(
            @McpToolParam(description = "The from side's connection id, from list_connections.") UUID connectionId,
            @McpToolParam(description = "The from side's bucket.") String bucket,
            @McpToolParam(description = "The from side's full key.") String key,
            @McpToolParam(
                            description = "An old version of the from side, from list_object_versions; "
                                    + "leave out for the current file.",
                            required = false)
                    String versionId,
            @McpToolParam(description = "The to side's connection id; defaults to connectionId.", required = false)
                    UUID toConnectionId,
            @McpToolParam(description = "The to side's bucket; defaults to bucket.", required = false) String toBucket,
            @McpToolParam(description = "The to side's key; defaults to key.", required = false) String toKey,
            @McpToolParam(
                            description = "An old version of the to side; leave out for the current file.",
                            required = false)
                    String toVersionId,
            @McpToolParam(description = "Treat lines that differ only in whitespace as equal.", required = false)
                    Boolean ignoreWhitespace,
            @McpToolParam(description = "Unchanged lines shown around each change, 0-20 (default 3).", required = false)
                    Integer context,
            @McpToolParam(description = "Answer the counts only, without the diff text.", required = false)
                    Boolean summaryOnly,
            @McpToolParam(
                            description = "Cap the bytes of diff text this answer may carry. Only lowers the "
                                    + "server's own ceiling.",
                            required = false)
                    Integer maxBytes) {
        return compareObjects(
                callContext.caller(),
                connectionId,
                bucket,
                key,
                versionId,
                toConnectionId,
                toBucket,
                toKey,
                toVersionId,
                ignoreWhitespace,
                context,
                summaryOnly,
                maxBytes);
    }

    /** {@link #compareObjects} for a caller passed explicitly. */
    public McpObjectComparison compareObjects(
            ToolCaller caller,
            UUID connectionId,
            String bucket,
            String key,
            String versionId,
            UUID toConnectionId,
            String toBucket,
            String toKey,
            String toVersionId,
            Boolean ignoreWhitespace,
            Integer context,
            Boolean summaryOnly,
            Integer maxBytes) {
        callContext.requireOperations(caller, OPENING);
        Side from = new Side("from", connectionId, bucket, key, blankToNull(versionId));
        Side to = new Side(
                "to",
                toConnectionId == null ? connectionId : toConnectionId,
                isBlank(toBucket) ? bucket : toBucket,
                isBlank(toKey) ? key : toKey,
                blankToNull(toVersionId));
        requireNamed(from);
        requireNamed(to);
        if (from.namesSameFileAs(to)) {
            throw new McpToolException("Both sides name the same file. Name another file with toKey (and "
                    + "toBucket or toConnectionId), or an old version with versionId or toVersionId.");
        }
        if (from.versionId() != null || to.versionId() != null) {
            callContext.requireOperations(caller, OPENING_VERSION);
        }
        int lines = context == null ? DEFAULT_CONTEXT : context;
        if (lines < 0 || lines > MAX_CONTEXT) {
            throw new McpToolException(
                    "context is the number of unchanged lines around each change, 0 to %d.".formatted(MAX_CONTEXT));
        }

        // Both connections are resolved before either is read; a share's level and History are
        // checked by each side's gateway on its first call.
        ConnectionAccess fromAccess = onSide(
                caller, from, () -> callContext.authorizeConnection(caller, from.operations(), from.connectionId()));
        ConnectionAccess toAccess =
                onSide(caller, to, () -> callContext.authorizeConnection(caller, to.operations(), to.connectionId()));
        int limit = readLimits.clamp(null);
        ComparedObject fromObject = onSide(caller, from, () -> read(caller, fromAccess, from, limit));
        ComparedObject toObject = onSide(caller, to, () -> read(caller, toAccess, to, limit));

        boolean twoConnections = !from.connectionId().equals(to.connectionId());
        ComparisonSettings settings = new ComparisonSettings(
                label(from, fromAccess, twoConnections),
                label(to, toAccess, twoConnections),
                Boolean.TRUE.equals(ignoreWhitespace),
                lines,
                readLimits.clamp(maxBytes),
                Boolean.TRUE.equals(summaryOnly));
        ObjectComparison comparison;
        try {
            comparison = objectComparisonService.compare(fromObject, toObject, settings);
        } catch (DiffPoolFullException poolFull) {
            log.warn("compare_objects refused, diff pool full (userId={})", caller.userId());
            throw new McpToolException(DIFF_POOL_FULL);
        }
        return answer(from, fromObject, to, toObject, comparison, limit);
    }

    private ComparedObject read(ToolCaller caller, ConnectionAccess access, Side side, int limit) {
        StorageGateway gateway = callContext.gatewayFor(caller, access, side.bucket());
        try {
            return objectComparisonService.read(gateway, side.bucket(), side.key(), side.versionId(), limit);
        } catch (StorageException storageError) {
            // A missing bucket is a 404 too, and its own message says so better than "no file".
            if (storageError.getKind() == StorageException.Kind.SERVICE
                    && storageError.getStatusCode() == 404
                    && !"NoSuchBucket".equals(storageError.getErrorCode())) {
                throw new McpToolException(
                        side.versionId() == null
                                ? "There is no file at %s.".formatted(side.path())
                                : "There is no such version at %s.".formatted(side.path()));
            }
            throw storageError;
        } catch (ObjectChangingException changing) {
            throw new McpToolException(CHANGING);
        }
    }

    /** The call, with any refusal or failure on it naming its side, as "from: ..." or "to: ...". */
    private static <T> T onSide(ToolCaller caller, Side side, Supplier<T> call) {
        try {
            return McpStorageErrors.mapped(caller.userId(), side.connectionId(), call);
        } catch (McpToolException refusal) {
            throw new McpToolException(side.name() + ": " + refusal.getMessage());
        }
    }

    /** The bucket and key, and the connection's name when the two sides are on different ones. */
    private static String label(Side side, ConnectionAccess access, boolean twoConnections) {
        if (!twoConnections) {
            return side.path();
        }
        String name = access.connection().getConnectionName();
        return (isBlank(name) ? side.connectionId().toString() : name) + ": " + side.path();
    }

    private static McpObjectComparison answer(
            Side from,
            ComparedObject fromObject,
            Side to,
            ComparedObject toObject,
            ObjectComparison comparison,
            int limit) {
        TextDiffResult diff = comparison.diff();
        ObjectComparison.NotComparable why = comparison.whyNotComparable();
        McpComparisonSummary summary = diff == null
                ? null
                : new McpComparisonSummary(
                        diff.fromLines(),
                        diff.toLines(),
                        diff.linesAdded(),
                        diff.linesRemoved(),
                        diff.hunks(),
                        diff.hunksShown(),
                        diff.onlyDiffersIn() == null
                                ? null
                                : diff.onlyDiffersIn().stream().map(Enum::name).toList());
        return new McpObjectComparison(
                file(from, fromObject),
                file(to, toObject),
                why == null,
                why == null ? null : why.name(),
                comparison.identical(),
                comparison.sameEtag(),
                summary,
                diff == null ? null : diff.diff(),
                diff != null && diff.truncated(),
                reason(why, fromObject, toObject, diff, limit));
    }

    private static McpComparedFile file(Side side, ComparedObject object) {
        return new McpComparedFile(
                side.connectionId(),
                side.bucket(),
                side.key(),
                side.versionId(),
                object.size(),
                object.eTag(),
                object.lastModified());
    }

    private static String reason(
            ObjectComparison.NotComparable why,
            ComparedObject from,
            ComparedObject to,
            TextDiffResult diff,
            int limit) {
        if (why == ObjectComparison.NotComparable.TOO_LARGE) {
            String sides = from.tooLarge() && to.tooLarge()
                    ? "Both files are"
                    : from.tooLarge() ? "The from file is" : "The to file is";
            return ("%s larger than the %d bytes this tool reads, so nothing was compared. read_object with "
                            + "head, tail or offset reads part of a file.")
                    .formatted(sides, limit);
        }
        if (why == ObjectComparison.NotComparable.NOT_TEXT) {
            return "A side is not UTF-8 text, so no diff was made; identical still says whether the bytes are equal.";
        }
        if (why == ObjectComparison.NotComparable.TOO_DIFFERENT) {
            return diff.note() + " Only the line counts are given; read the files to see them.";
        }
        if (diff == null) {
            return null;
        }
        if (diff.truncated()) {
            String cut = "The diff is longer than this answer may carry: %d of %d hunks are shown. Lower context, "
                            .formatted(diff.hunksShown(), diff.hunks())
                    + "or read the rest with read_object.";
            return diff.note() == null ? cut : diff.note() + " " + cut;
        }
        return diff.note();
    }

    private static void requireNamed(Side side) {
        if (isBlank(side.bucket())) {
            throw new McpToolException(side.name() + ": name the bucket.");
        }
        if (isBlank(side.key()) || side.key().endsWith("/")) {
            throw new McpToolException(side.name() + ": name a file by its full key; folders are not compared.");
        }
        if (side.connectionId() == null) {
            throw new McpToolException(side.name() + ": name the connection by its id from list_connections.");
        }
    }

    private static String blankToNull(String value) {
        return isBlank(value) ? null : value;
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}
