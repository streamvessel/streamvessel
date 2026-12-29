package com.streamvessel.be.mcp.tool;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpProgress;
import com.streamvessel.be.mcp.McpProperties;
import com.streamvessel.be.mcp.McpStorageErrors;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.ToolCaller;
import com.streamvessel.be.mcp.dto.McpObjectEntry;
import com.streamvessel.be.mcp.dto.McpObjectMatches;
import com.streamvessel.be.mcp.dto.McpPrefixStats;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.PrefixScan;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.McpToolParam;
import org.springframework.ai.mcp.annotation.context.McpSyncRequestContext;
import org.springframework.stereotype.Component;

/**
 * The READ-scope tools that answer a question about a whole prefix rather than about one folder or
 * one object. Both walk it with {@link PrefixScan} under a key ceiling and say so when they stop
 * early, because a search that quietly examined a tenth of a bucket answers "no matches" in exactly
 * the same words as an exhaustive one.
 */
@Component
public class McpSearchTools {

    /** A key cannot exceed this, so a longer prefix matches nothing and only costs a round trip
     *  and a note the model has to read. */
    private static final int MAX_PREFIX_LENGTH = 1024;

    private final McpCallContext callContext;
    private final McpProperties.Listing listing;
    private final int scanMaxKeys;

    public McpSearchTools(McpCallContext callContext, McpProperties properties) {
        this.callContext = callContext;
        this.listing = properties.list();
        this.scanMaxKeys = properties.scan().maxKeys();
    }

    @McpTool(
            name = "find_objects",
            description = "Finds objects at any depth under a prefix whose key matches a pattern, "
                    + "instead of listing folders one level at a time. Pass exactly one of glob or "
                    + "regex. A glob must describe the WHOLE key: '*.csv' finds every CSV however "
                    + "deeply nested, and '*invoice*' finds keys containing 'invoice', but plain "
                    + "'invoice' matches nothing. In a glob '*' matches any characters including "
                    + "'/', and '?' matches one. A regex is instead searched anywhere in the key, "
                    + "so '\\.csv$' finds every CSV and '^data/[0-9]{4}/' matches by shape. Both "
                    + "are case-sensitive and see the full key, prefix included. Reports how many "
                    + "keys it examined and whether it stopped early.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Find objects by name",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpObjectMatches findObjects(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(
                            description =
                                    "Key prefix to search under, e.g. 'data/'. Empty searches " + "the whole bucket.",
                            required = false)
                    String prefix,
            @McpToolParam(description = "Glob to match the whole key against, e.g. '*.csv'.", required = false)
                    String glob,
            @McpToolParam(description = "Regular expression searched in the key, e.g. '\\.csv$'.", required = false)
                    String regex,
            @McpToolParam(description = "Max matches to return (default 100, max 500).", required = false)
                    Integer limit,
            McpSyncRequestContext progressContext) {
        return findObjects(callContext.caller(), connectionId, bucket, prefix, glob, regex, limit, progressContext);
    }

    /** {@link #findObjects} for a caller passed explicitly. */
    public McpObjectMatches findObjects(
            ToolCaller caller,
            UUID connectionId,
            String bucket,
            String prefix,
            String glob,
            String regex,
            Integer limit,
            McpSyncRequestContext progressContext) {
        Long userId = callContext.requireOperations(caller, Set.of(FileOperation.LIST));
        KeyPattern pattern = KeyPattern.of(glob, regex);
        int wanted = listing.clamp(limit);
        String under = requireUsablePrefix(prefix);
        McpProgress progress = McpProgress.of(progressContext, "keys examined");
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, Set.of(FileOperation.LIST), connectionId, bucket);
            List<McpObjectEntry> found = new ArrayList<>();
            PrefixScan.Result scan = PrefixScan.scan(gw, bucket, under, scanMaxKeys, objects -> {
                progress.advance(objects.size());
                for (S3ObjectBrief object : objects) {
                    if (found.size() > wanted) {
                        // One match past the limit is all the proof that more exist; matching the
                        // rest of the page would be work whose only product is discarded.
                        break;
                    }
                    if (pattern.matches(object.getKey())) {
                        found.add(McpObjectTools.toEntry(object));
                    }
                }
                return found.size() < wanted;
            });
            boolean overshot = found.size() > wanted;
            List<McpObjectEntry> results = overshot ? List.copyOf(found.subList(0, wanted)) : found;
            boolean truncated = scan.truncated() || overshot;
            return new McpObjectMatches(
                    results, scan.scanned(), truncated, findNote(results.size(), scan.scanned(), under, truncated));
        });
    }

    @McpTool(
            name = "stat_prefix",
            description = "How many objects sit under a prefix at any depth, how many bytes they "
                    + "take together, and which is newest and largest. Call it before delete_prefix "
                    + "to tell the user what would be destroyed - but end the prefix in '/' when "
                    + "you do, because an unslashed 'old-logs' also counts 'old-logs-archive/...', "
                    + "which delete_prefix would refuse to touch.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Measure a folder",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpPrefixStats statPrefix(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(
                            description = "Key prefix to measure, e.g. 'logs/'. Empty measures the " + "whole bucket.",
                            required = false)
                    String prefix,
            McpSyncRequestContext progressContext) {
        return statPrefix(callContext.caller(), connectionId, bucket, prefix, progressContext);
    }

    /** {@link #statPrefix} for a caller passed explicitly. */
    public McpPrefixStats statPrefix(
            ToolCaller caller, UUID connectionId, String bucket, String prefix, McpSyncRequestContext progressContext) {
        Long userId = callContext.requireOperations(caller, Set.of(FileOperation.LIST));
        String under = requireUsablePrefix(prefix);
        McpProgress progress = McpProgress.of(progressContext, "objects measured");
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, Set.of(FileOperation.LIST), connectionId, bucket);
            Totals totals = new Totals();
            PrefixScan.Result scan = PrefixScan.scan(gw, bucket, under, scanMaxKeys, objects -> {
                objects.forEach(totals::add);
                progress.advance(objects.size());
                return true;
            });
            return new McpPrefixStats(
                    scan.scanned(),
                    totals.totalBytes,
                    McpObjectTools.toEntry(totals.newest),
                    McpObjectTools.toEntry(totals.largest),
                    scan.truncated(),
                    statNote(scan, under, totals.totalBytes));
        });
    }

    /**
     * A truncated search reports what it listed and never a match count: the scan stops matching
     * once the limit is met, so any total it gave would be a floor presented as a total - and this
     * sentence is what a model relays to the user.
     */
    private static String findNote(int listed, int scanned, String prefix, boolean truncated) {
        if (truncated) {
            return ("Examined %d keys under '%s' and listed %d matches. The search stopped before "
                            + "the end of the prefix, so more may match than are listed. Search a narrower "
                            + "prefix to see the rest.")
                    .formatted(scanned, prefix, listed);
        }
        return "Examined %d keys under '%s' and matched %d. That is every match under the prefix."
                .formatted(scanned, prefix, listed);
    }

    private String statNote(PrefixScan.Result scan, String prefix, long totalBytes) {
        if (scan.truncated()) {
            return ("Stopped at the %d-key scan limit after %d objects (%d bytes) under '%s'. "
                            + "More remain, so both figures are a floor rather than a total.")
                    .formatted(scanMaxKeys, scan.scanned(), totalBytes, prefix);
        }
        return "%d objects under '%s', %d bytes in total.".formatted(scan.scanned(), prefix, totalBytes);
    }

    private static String requireUsablePrefix(String prefix) {
        if (prefix == null) {
            return "";
        }
        if (prefix.length() > MAX_PREFIX_LENGTH) {
            throw new McpToolException(("That prefix is %d characters and the limit is %d, which is also the longest "
                            + "key the storage accepts - nothing could match it.")
                    .formatted(prefix.length(), MAX_PREFIX_LENGTH));
        }
        return prefix;
    }

    private static final class Totals {

        private long totalBytes;
        private S3ObjectBrief newest;
        private S3ObjectBrief largest;

        private void add(S3ObjectBrief object) {
            long size = sizeOf(object);
            totalBytes += size;
            if (newest == null || isAfter(object.getLastModified(), newest.getLastModified())) {
                newest = object;
            }
            if (largest == null || size > sizeOf(largest)) {
                largest = object;
            }
        }

        private static boolean isAfter(Date candidate, Date incumbent) {
            return candidate != null && (incumbent == null || candidate.after(incumbent));
        }

        private static long sizeOf(S3ObjectBrief object) {
            return object.getSize() == null ? 0L : object.getSize();
        }
    }
}
