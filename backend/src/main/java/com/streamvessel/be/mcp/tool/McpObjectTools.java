package com.streamvessel.be.mcp.tool;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpProperties;
import com.streamvessel.be.mcp.McpStorageErrors;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.ToolCaller;
import com.streamvessel.be.mcp.dto.McpDownloadLinkOutcome;
import com.streamvessel.be.mcp.dto.McpDownloadLinks;
import com.streamvessel.be.mcp.dto.McpLink;
import com.streamvessel.be.mcp.dto.McpObjectContent;
import com.streamvessel.be.mcp.dto.McpObjectEntry;
import com.streamvessel.be.mcp.dto.McpObjectListing;
import com.streamvessel.be.mcp.dto.McpObjectMetadata;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.StorageItemService;
import com.streamvessel.be.service.model.StorageItem;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import lombok.extern.slf4j.Slf4j;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.McpToolParam;
import org.springframework.stereotype.Component;

/** The READ-scope object tools. */
@Slf4j
@Component
public class McpObjectTools {

    private final McpCallContext callContext;
    private final S3Service s3Service;
    private final ObjectReader objectReader;
    private final StorageItemService storageItemService;

    /**
     * Keys one create_download_links call takes. A constant, not a property, so the tool's
     * description can state it: a model told the limit up front plans its batches, where one told
     * nothing finds out by being refused. A signed URL is several hundred characters, so this is the
     * same context budget as presign_upload_parts' 20.
     */
    static final int MAX_LINKS_PER_CALL = 20;

    private final McpProperties.Listing listing;
    private final McpProperties.Link link;

    public McpObjectTools(
            McpCallContext callContext,
            S3Service s3Service,
            ObjectReader objectReader,
            StorageItemService storageItemService,
            McpProperties properties) {
        this.callContext = callContext;
        this.s3Service = s3Service;
        this.objectReader = objectReader;
        this.storageItemService = storageItemService;
        this.listing = properties.list();
        this.link = properties.link();
    }

    @McpTool(
            name = "list_objects",
            description = "Lists objects and sub-folders under a prefix, one page at a time. "
                    + "Pass nextPageToken back as pageToken to continue. By default it shows one "
                    + "folder level; set recursive to list every object below the prefix instead. "
                    + "To search by name, or to total up a prefix, use find_objects or stat_prefix "
                    + "rather than paging through it here.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "List a folder",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpObjectListing listObjects(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Key prefix, e.g. 'docs/'. Empty for the root.", required = false)
                    String prefix,
            @McpToolParam(description = "Max objects to return (default 100, max 500).", required = false)
                    Integer pageSize,
            @McpToolParam(
                            description = "Token from a previous call's nextPageToken. Only valid "
                                    + "with the same recursive setting the token came from.",
                            required = false)
                    String pageToken,
            @McpToolParam(
                            description = "List objects at every depth below the prefix. Sub-folder "
                                    + "names come back empty when set, because there are no levels left to open. "
                                    + "On a scoped or shared connection this only works from inside a granted "
                                    + "prefix; leave it off to browse down to one.",
                            required = false)
                    Boolean recursive) {
        return listObjects(callContext.caller(), connectionId, bucket, prefix, pageSize, pageToken, recursive);
    }

    /** {@link #listObjects} for a caller passed explicitly. */
    public McpObjectListing listObjects(
            ToolCaller caller,
            UUID connectionId,
            String bucket,
            String prefix,
            Integer pageSize,
            String pageToken,
            Boolean recursive) {
        Long userId = callContext.requireOperations(caller, Set.of(FileOperation.LIST));
        int size = listing.clamp(pageSize);
        // A null delimiter is "every key below the prefix".
        String delimiter = Boolean.TRUE.equals(recursive) ? null : "/";
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, Set.of(FileOperation.LIST), connectionId, bucket);
            ObjectPage page = gw.listPage(bucket, prefix == null ? "" : prefix, delimiter, size, pageToken);
            return new McpObjectListing(
                    page.objects().stream().map(McpObjectTools::toEntry).toList(),
                    page.commonPrefixes(),
                    page.nextContinuationToken(),
                    page.nextContinuationToken() != null);
        });
    }

    @McpTool(
            name = "get_object_metadata",
            description = "Describes one key without reading it: whether anything is there, whether it "
                    + "is a folder (a key written without its slash that other keys sit under), and "
                    + "for an object its size, content type, last-modified time, ETag, storage class "
                    + "and user metadata, plus the permission you hold there (READ, WRITE or FULL; "
                    + "null when you may only browse; for a missing key, what you could do writing "
                    + "it). A missing key or a folder is an answer, not an error. To edit a file, call "
                    + "this before read_object and pass its etag as write_object's ifMatch: the write "
                    + "is then refused if someone changed the file in between, rather than "
                    + "overwriting their edit.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Get object metadata",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpObjectMetadata getObjectMetadata(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key, or a folder's key with or without its slash.") String key) {
        return getObjectMetadata(callContext.caller(), connectionId, bucket, key);
    }

    /** {@link #getObjectMetadata} for a caller passed explicitly. */
    public McpObjectMetadata getObjectMetadata(ToolCaller caller, UUID connectionId, String bucket, String key) {
        Long userId = callContext.requireOperations(caller, Set.of(FileOperation.OPEN));
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, Set.of(FileOperation.OPEN), connectionId, bucket);
            StorageItem item = storageItemService.describe(gw, bucket, key);
            return toMetadata(key, item, callContext.operationsOf(caller));
        });
    }

    @McpTool(
            name = "read_object",
            description = "Reads a text object's content. Large or binary objects come back as a "
                    + "download URL instead. To sample a large text file, pass head or tail for "
                    + "whole lines from either end, or offset and length to read a byte window "
                    + "anywhere in it. maxBytes lowers the size of the answer.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Read an object",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpObjectContent readObject(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key.") String key,
            @McpToolParam(description = "Return only the first N lines.", required = false) Integer head,
            @McpToolParam(description = "Return only the last N lines.", required = false) Integer tail,
            @McpToolParam(
                            description = "Byte to start reading at, 0-based. Not combinable with "
                                    + "head or tail. The window is not line-aligned.",
                            required = false)
                    Long offset,
            @McpToolParam(
                            description =
                                    "How many bytes to read from offset; defaults to the " + "answer's byte ceiling.",
                            required = false)
                    Integer length,
            @McpToolParam(
                            description = "Cap the bytes this answer may carry. Only lowers the "
                                    + "server's own ceiling, never raises it.",
                            required = false)
                    Integer maxBytes) {
        return readObject(callContext.caller(), connectionId, bucket, key, head, tail, offset, length, maxBytes);
    }

    /** {@link #readObject} for a caller passed explicitly. */
    public McpObjectContent readObject(
            ToolCaller caller,
            UUID connectionId,
            String bucket,
            String key,
            Integer head,
            Integer tail,
            Long offset,
            Integer length,
            Integer maxBytes) {
        Long userId = callContext.requireOperations(caller, Set.of(FileOperation.OPEN));
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, Set.of(FileOperation.OPEN), connectionId, bucket);
            return objectReader.read(gw, bucket, key, new ReadOptions(head, tail, offset, length, maxBytes));
        });
    }

    @McpTool(
            name = "create_download_link",
            description = "A short-lived pre-signed URL for downloading an object. "
                    + "Use for binary or large objects instead of reading them.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Create a download link",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpLink createDownloadLink(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key.") String key,
            @McpToolParam(
                            description = "How long the URL stays valid, 1-60 minutes (default 15). "
                                    + "Values outside that range are clamped, and expiresInMinutes reports what the "
                                    + "URL actually got.",
                            required = false)
                    Integer expiresInMinutes) {
        return createDownloadLink(callContext.caller(), connectionId, bucket, key, expiresInMinutes);
    }

    /** {@link #createDownloadLink} for a caller passed explicitly. */
    public McpLink createDownloadLink(
            ToolCaller caller, UUID connectionId, String bucket, String key, Integer expiresInMinutes) {
        Long userId = callContext.requireOperations(caller, Set.of(FileOperation.OPEN));
        int minutes = link.clamp(expiresInMinutes);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, Set.of(FileOperation.OPEN), connectionId, bucket);
            int effective = gw.effectivePresignMinutes(minutes);
            return new McpLink(s3Service.getPresignedLinkByKey(gw, bucket, key, effective), effective);
        });
    }

    @McpTool(
            name = "create_download_links",
            description = "Short-lived pre-signed download URLs for several objects in one bucket at "
                    + "once - the batch form of create_download_link. Name each object by its full "
                    + "key, as list_objects or find_objects reported it. Each distinct key gets its own "
                    + "entry: a URL, or the reason it got none. Existence is not checked, so a key "
                    + "that names nothing still gets a URL, which answers 404.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Create download links",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpDownloadLinks createDownloadLinks(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(
                            description = "Full object keys, at most " + MAX_LINKS_PER_CALL
                                    + ". A folder prefix ending in '/' is not an object.")
                    List<String> keys,
            @McpToolParam(
                            description = "How long every URL stays valid, 1-60 minutes (default 15). "
                                    + "Values outside that range are clamped, and expiresInMinutes reports what the "
                                    + "URLs actually got.",
                            required = false)
                    Integer expiresInMinutes) {
        return createDownloadLinks(callContext.caller(), connectionId, bucket, keys, expiresInMinutes);
    }

    /** {@link #createDownloadLinks} for a caller passed explicitly. */
    public McpDownloadLinks createDownloadLinks(
            ToolCaller caller, UUID connectionId, String bucket, List<String> keys, Integer expiresInMinutes) {
        Long userId = callContext.requireOperations(caller, Set.of(FileOperation.OPEN));
        List<String> wanted = requireLinkableKeys(keys);
        int minutes = link.clamp(expiresInMinutes);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, Set.of(FileOperation.OPEN), connectionId, bucket);
            int effective = gw.effectivePresignMinutes(minutes);
            List<McpDownloadLinkOutcome> outcomes = new ArrayList<>(wanted.size());
            for (String key : wanted) {
                outcomes.add(linkFor(gw, connectionId, bucket, key, effective));
            }
            return summarise(outcomes, effective);
        });
    }

    /** Refused whole, before anything is signed: a caller handed fewer links than it asked for
     *  without a reason per key would not know which ones to ask for again. */
    private List<String> requireLinkableKeys(List<String> keys) {
        if (keys == null || keys.isEmpty()) {
            throw new McpToolException("Name at least one object key to link to.");
        }
        if (keys.size() > MAX_LINKS_PER_CALL) {
            throw new McpToolException(("%d keys is more than one call takes - at most %d. Ask for them in "
                            + "batches; each call reports one entry per key.")
                    .formatted(keys.size(), MAX_LINKS_PER_CALL));
        }
        if (keys.stream().anyMatch(key -> key == null || key.isBlank())) {
            throw new McpToolException(
                    "Every key must be a full object key; a blank one names nothing. No links were created.");
        }
        return keys.stream().distinct().toList();
    }

    /** A key the boundary or the provider refuses is that key's outcome, not the call's: its
     *  neighbours' URLs are as good as they would have been on their own. */
    private McpDownloadLinkOutcome linkFor(
            StorageGateway gw, UUID connectionId, String bucket, String key, int minutes) {
        if (key.endsWith("/")) {
            return new McpDownloadLinkOutcome(
                    key,
                    null,
                    "That is a folder prefix, not an object. List it with list_objects or find_objects and ask "
                            + "for the keys inside.");
        }
        try {
            return new McpDownloadLinkOutcome(key, s3Service.getPresignedLinkByKey(gw, bucket, key, minutes), null);
        } catch (ScopeDeniedException | StorageException e) {
            log.warn(
                    "MCP batch download link refused for one key (connectionId={}, key={}): {}",
                    connectionId,
                    key,
                    McpStorageErrors.logDetail(e));
            return new McpDownloadLinkOutcome(key, null, McpStorageErrors.describeRunFailure(e));
        }
    }

    private static McpDownloadLinks summarise(List<McpDownloadLinkOutcome> outcomes, int minutes) {
        int created = (int) outcomes.stream().filter(o -> o.url() != null).count();
        int failed = outcomes.size() - created;
        String note = "%d download link(s), valid for %d minute(s).".formatted(created, minutes);
        if (failed > 0) {
            note += " %d key(s) got none - see each entry's reason.".formatted(failed);
        }
        return new McpDownloadLinks(outcomes, minutes, created, failed, note);
    }

    /**
     * One object read by a HEAD, where the caller may do {@code allowed}. A missing length stays
     * {@code null}, as {@code read_object} reports it — one unknown, one answer.
     */
    static McpObjectMetadata toMetadata(String key, ObjectMeta meta, List<String> allowed) {
        return new McpObjectMetadata(
                key,
                true,
                false,
                meta.contentLength(),
                meta.contentType(),
                meta.lastModified(),
                meta.eTag(),
                meta.storageClass(),
                meta.userMetadata(),
                allowed);
    }

    /** What a key names, with what both its level and the token allow there. */
    static McpObjectMetadata toMetadata(String key, StorageItem item, Set<FileOperation> tokenOperations) {
        List<String> held = allowedOperations(item.permission(), tokenOperations);
        if (item.metadata() != null) {
            return toMetadata(key, item.metadata(), held);
        }
        return new McpObjectMetadata(key, item.exists(), item.folder(), null, null, null, null, null, null, held);
    }

    /**
     * What the caller may do where the grant's level is {@code level}: the operations both it and
     * the token allow, by name. Null where no scope covers the key (browse only, or no grant).
     */
    static List<String> allowedOperations(SharePermission level, Set<FileOperation> tokenOperations) {
        if (level == null) {
            return null;
        }
        return FileOperation.allowedBy(level).stream()
                .filter(tokenOperations::contains)
                .map(FileOperation::name)
                .toList();
    }

    /** One listed object, as both the listing and the search tools report it. */
    static McpObjectEntry toEntry(S3ObjectBrief object) {
        return object == null
                ? null
                : new McpObjectEntry(object.getKey(), object.getSize(), toInstant(object.getLastModified()));
    }

    static Instant toInstant(Date date) {
        return date == null ? null : date.toInstant();
    }
}
