package com.streamvessel.be.mcp.tool;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpProgress;
import com.streamvessel.be.mcp.McpProperties;
import com.streamvessel.be.mcp.McpStorageErrors;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.ToolCaller;
import com.streamvessel.be.mcp.dto.McpBatchDeleteResult;
import com.streamvessel.be.mcp.dto.McpDeleteResult;
import com.streamvessel.be.mcp.dto.McpObjectBrief;
import com.streamvessel.be.mcp.dto.McpObjectMetadata;
import com.streamvessel.be.mcp.dto.McpPrefixCopyResult;
import com.streamvessel.be.mcp.dto.McpUploadLink;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.WriteConflictException;
import com.streamvessel.be.service.model.DeleteResult;
import com.streamvessel.be.service.model.PartialDeleteException;
import com.streamvessel.be.service.model.PartialPrefixCopyException;
import com.streamvessel.be.service.model.PrefixCopy;
import com.streamvessel.be.service.model.PrefixCopyResult;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.storage.DeleteFailure;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.PresignedPut;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import lombok.extern.slf4j.Slf4j;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.McpToolParam;
import org.springframework.ai.mcp.annotation.context.McpSyncRequestContext;
import org.springframework.stereotype.Component;

/**
 * The tools above READ scope. All default {@code overwrite} to {@code false} and declare
 * {@code destructiveHint=true} — no bucket versioning is assumed anywhere here, so replacing an
 * existing key is irreversible, {@code copy_object} included.
 */
@Slf4j
@Component
public class McpMutationTools {

    /** Refusals named in a note before it turns into a wall of keys. */
    private static final int NAMED_REFUSALS = 5;

    private static final String EMPTY_FOLDERS_LEFT =
            " The storage would not remove every folder this emptied, so empty folders may remain.";

    private final McpCallContext callContext;
    private final S3Service s3Service;
    private final int maxWriteBytes;
    private final McpProperties.Link link;
    private final int deletePrefixMaxObjects;
    private final int copyPrefixMaxObjects;

    /** The merge reads the object's metadata before it writes, and answers with it, so it opens too. */
    private static final Set<FileOperation> EDITING_METADATA =
            Set.of(FileOperation.OPEN, FileOperation.WRITE, FileOperation.REPLACE);

    /** A folder is listed to find what to delete. */
    private static final Set<FileOperation> DELETING_A_FOLDER = Set.of(FileOperation.LIST, FileOperation.DELETE);

    public McpMutationTools(McpCallContext callContext, S3Service s3Service, McpProperties properties) {
        this.callContext = callContext;
        this.s3Service = s3Service;
        this.maxWriteBytes = properties.write().maxBytes();
        this.link = properties.link();
        this.deletePrefixMaxObjects = properties.deletePrefix().maxObjects();
        this.copyPrefixMaxObjects = properties.copyPrefix().maxObjects();
    }

    @McpTool(
            name = "write_object",
            description = "Writes UTF-8 text to an object. Fails if the key already exists unless "
                    + "overwrite is true or ifMatch is given — overwriting is irreversible. To write "
                    + "back a file you read, call get_object_metadata before you read its content and "
                    + "pass the ETag it reports as ifMatch (taken after the read, it would miss a change "
                    + "made in between): the write then happens only if nobody changed the object "
                    + "since, and is refused otherwise. The result's etag is the revision written, to pass as "
                    + "ifMatch on your next write. The result's ifMatchCheck says how ifMatch was held: "
                    + "CHECKED_BY_PROVIDER means the storage itself refused any other revision; "
                    + "CHECKED_BEFORE_WRITE means the provider is not known to honour ifMatch, so the "
                    + "revision was compared just before writing, and a change made while the write ran "
                    + "would be overwritten - tell the user when that matters. Use create_upload_link for "
                    + "binary or large content.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Write an object",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = false))
    public McpObjectBrief writeObject(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key.") String key,
            @McpToolParam(description = "UTF-8 text content.") String content,
            @McpToolParam(description = "Content type; defaults to text/plain.", required = false) String contentType,
            @McpToolParam(description = "Replace the object if the key already exists.", required = false)
                    Boolean overwrite,
            @McpToolParam(
                            description = "The ETag of the revision you read. The object is replaced only if it "
                                    + "is still that revision; if it changed or was deleted the write is refused "
                                    + "and nothing is written. Implies the object exists, so overwrite is not "
                                    + "needed with it.",
                            required = false)
                    String ifMatch) {
        return writeObject(callContext.caller(), connectionId, bucket, key, content, contentType, overwrite, ifMatch);
    }

    /** {@link #writeObject} for a caller passed explicitly. */
    public McpObjectBrief writeObject(
            ToolCaller caller,
            UUID connectionId,
            String bucket,
            String key,
            String content,
            String contentType,
            Boolean overwrite,
            String ifMatch) {
        String expectedETag = ifMatch == null || ifMatch.isBlank() ? null : ifMatch;
        Set<FileOperation> needed =
                McpObjectGuards.writing(expectedETag != null || Boolean.TRUE.equals(overwrite), FileOperation.WRITE);
        Long userId = callContext.requireOperations(caller, needed);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            // Chars before bytes: UTF-8 never spends under a byte on a char. A context guard
            // only — the transport already materialized the whole body before this runs.
            if (content.length() > maxWriteBytes) {
                throw tooLarge("%d characters".formatted(content.length()));
            }
            byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
            if (bytes.length > maxWriteBytes) {
                throw tooLarge("%d bytes".formatted(bytes.length));
            }
            String type = McpObjectGuards.contentType(contentType);
            StorageGateway gw = callContext.authorize(caller, needed, connectionId, bucket);
            // Without Replace and delete the gateway refuses a taken name on the write itself.
            if (expectedETag == null && callContext.allows(caller, FileOperation.REPLACE)) {
                McpObjectGuards.requireAbsentUnlessOverwriting(s3Service, gw, bucket, key, overwrite);
            }
            try {
                return McpObjectGuards.toBrief(
                        s3Service.saveObject(gw, bucket, key, bytes, type == null ? "text/plain" : type, expectedETag));
            } catch (WriteConflictException e) {
                // Logged here: the refusal below is curated, so the mapper passes it on unlogged.
                log.warn(
                        "MCP conditional write lost (userId={}, connectionId={}): {}",
                        userId,
                        connectionId,
                        e.summary());
                throw new McpToolException(
                        "The object changed since you read it; read it again before writing. Nothing was written.");
            } catch (StorageException e) {
                if (expectedETag == null || !isMissingKey(e)) {
                    throw e;
                }
                log.warn(
                        "MCP conditional write found no object (userId={}, connectionId={}): {}",
                        userId,
                        connectionId,
                        e.summary());
                throw new McpToolException(("'%s' no longer exists, so it is not the revision ifMatch names. "
                                + "Nothing was written; write without ifMatch to create it.")
                        .formatted(key));
            }
        });
    }

    /** AWS answers If-Match on a key with no object as a 404 rather than a 412. */
    private static boolean isMissingKey(StorageException e) {
        return e.getKind() == StorageException.Kind.SERVICE
                && e.getStatusCode() == 404
                && !"NoSuchBucket".equals(e.getErrorCode());
    }

    @McpTool(
            name = "create_upload_link",
            description = "A short-lived pre-signed PUT URL for uploading content directly. "
                    + "Refuses to mint the link if the key already exists unless overwrite is true. "
                    + "On AWS and Azure a link minted without overwrite also refuses to replace "
                    + "an object created after it was minted; elsewhere that check happens only at "
                    + "mint time, and the URL can still overwrite a key created afterward. The PUT "
                    + "must send every header in the result's headers, unchanged: the content "
                    + "headers and userMetadata given here are signed into the URL, and a missing or "
                    + "different header fails the upload. Headers left out take whatever the PUT sends.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Create an upload link",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = false))
    public McpUploadLink createUploadLink(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key.") String key,
            @McpToolParam(description = McpObjectGuards.CONTENT_TYPE, required = false) String contentType,
            @McpToolParam(description = McpObjectGuards.CONTENT_ENCODING, required = false) String contentEncoding,
            @McpToolParam(description = McpObjectGuards.CONTENT_LANGUAGE, required = false) String contentLanguage,
            @McpToolParam(description = McpObjectGuards.CACHE_CONTROL, required = false) String cacheControl,
            @McpToolParam(description = McpObjectGuards.CONTENT_DISPOSITION, required = false)
                    String contentDisposition,
            @McpToolParam(description = McpObjectGuards.USER_METADATA, required = false)
                    Map<String, String> userMetadata,
            @McpToolParam(description = "Allow the URL to replace an existing object.", required = false)
                    Boolean overwrite,
            @McpToolParam(
                            description = "How long the URL stays valid, 1-60 minutes (default 15). "
                                    + "Values outside that range are clamped, and expiresInMinutes reports what the "
                                    + "URL actually got.",
                            required = false)
                    Integer expiresInMinutes) {
        return createUploadLink(
                callContext.caller(),
                connectionId,
                bucket,
                key,
                contentType,
                contentEncoding,
                contentLanguage,
                cacheControl,
                contentDisposition,
                userMetadata,
                overwrite,
                expiresInMinutes);
    }

    /** {@link #createUploadLink} for a caller passed explicitly. */
    public McpUploadLink createUploadLink(
            ToolCaller caller,
            UUID connectionId,
            String bucket,
            String key,
            String contentType,
            String contentEncoding,
            String contentLanguage,
            String cacheControl,
            String contentDisposition,
            Map<String, String> userMetadata,
            Boolean overwrite,
            Integer expiresInMinutes) {
        Set<FileOperation> needed = McpObjectGuards.writing(Boolean.TRUE.equals(overwrite), FileOperation.WRITE);
        Long userId = callContext.requireOperations(caller, needed);
        ObjectAttributes attributes = McpObjectGuards.signedAttributes(
                contentType, contentEncoding, contentLanguage, cacheControl, contentDisposition, userMetadata);
        int minutes = link.clamp(expiresInMinutes);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            ConnectionAccess access = callContext.authorizeConnection(caller, needed, connectionId);
            StorageGateway gw = callContext.gatewayFor(caller, access, bucket);
            // The probe is a listing, which a key without List files may not make; its write still
            // fails on a missing bucket, only later.
            if (callContext.allows(caller, FileOperation.LIST)) {
                requireBucketReachable(gw, bucket, key);
            }
            McpObjectGuards.requireRoomUnlessOverwriting(
                    s3Service, gw, bucket, key, overwrite, callContext.allows(caller, FileOperation.REPLACE));
            // Signed only where the provider honours it: one that ignores it would let the link
            // overwrite while the headers claim it cannot.
            boolean createOnly = !Boolean.TRUE.equals(overwrite)
                    && callContext.capabilitiesOf(access).honoursIfNoneMatch();
            int effective = gw.effectivePresignMinutes(minutes);
            PresignedPut put = s3Service.presignUpload(gw, bucket, key, effective, createOnly, attributes);
            return new McpUploadLink(put.url(), effective, put.headers());
        });
    }

    @McpTool(
            name = "set_object_metadata",
            description = "Adds or replaces entries in an object's user metadata and leaves every "
                    + "entry it does not name alone. Pass set for entries to write, remove for "
                    + "names to drop, or both. Names are stored lower-cased, so 'Author' and "
                    + "'author' are one entry. This rewrites the object in place, so its "
                    + "last-modified time changes; the content is untouched.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Edit object metadata",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = false))
    public McpObjectMetadata setObjectMetadata(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key.") String key,
            @McpToolParam(description = "Entries to add or replace, as a map of name to value.", required = false)
                    Map<String, String> set,
            @McpToolParam(description = "Metadata names to delete.", required = false) List<String> remove) {
        return setObjectMetadata(callContext.caller(), connectionId, bucket, key, set, remove);
    }

    /** {@link #setObjectMetadata} for a caller passed explicitly. */
    public McpObjectMetadata setObjectMetadata(
            ToolCaller caller,
            UUID connectionId,
            String bucket,
            String key,
            Map<String, String> set,
            List<String> remove) {
        Long userId = callContext.requireOperations(caller, EDITING_METADATA);
        requireUsableMetadataChange(set, remove);
        McpObjectGuards.requireStorableMetadata(set);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, EDITING_METADATA, connectionId, bucket);
            return McpObjectTools.toMetadata(
                    key,
                    s3Service.mergeUserMetadata(gw, bucket, key, set, remove),
                    McpObjectTools.allowedOperations(gw.permissionAt(bucket, key), callContext.operationsOf(caller)));
        });
    }

    @McpTool(
            name = "copy_object",
            description = "Copies an object, leaving the source in place. Fails if the destination "
                    + "key already exists unless overwrite is true — overwriting is irreversible.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Copy an object",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = false))
    public McpObjectBrief copyObject(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Source bucket.") String sourceBucket,
            @McpToolParam(description = "Source key.") String sourceKey,
            @McpToolParam(description = "Destination bucket.") String destinationBucket,
            @McpToolParam(description = "Destination key.") String destinationKey,
            @McpToolParam(description = "Replace the destination object if its key already exists.", required = false)
                    Boolean overwrite) {
        return copyObject(
                callContext.caller(),
                connectionId,
                sourceBucket,
                sourceKey,
                destinationBucket,
                destinationKey,
                overwrite);
    }

    /** {@link #copyObject} for a caller passed explicitly. */
    public McpObjectBrief copyObject(
            ToolCaller caller,
            UUID connectionId,
            String sourceBucket,
            String sourceKey,
            String destinationBucket,
            String destinationKey,
            Boolean overwrite) {
        Set<FileOperation> needed =
                McpObjectGuards.writing(Boolean.TRUE.equals(overwrite), FileOperation.OPEN, FileOperation.WRITE);
        Long userId = callContext.requireOperations(caller, needed);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            requireDistinctSourceAndDestination("Copying", sourceBucket, sourceKey, destinationBucket, destinationKey);
            StorageGateway gw = callContext.authorize(caller, needed, connectionId, sourceBucket);
            // Without Replace and delete the gateway refuses a taken name on the copy itself.
            if (callContext.allows(caller, FileOperation.REPLACE)) {
                McpObjectGuards.requireAbsentUnlessOverwriting(
                        s3Service, gw, destinationBucket, destinationKey, overwrite);
            }
            return McpObjectGuards.toBrief(
                    s3Service.copyObject(gw, sourceBucket, sourceKey, destinationBucket, destinationKey));
        });
    }

    @McpTool(
            name = "move_object",
            description = "Moves an object: copies it to the destination, then permanently deletes "
                    + "the source. The destination must differ from the source. Fails if the "
                    + "destination key already exists unless overwrite is true — overwriting is "
                    + "irreversible, and so is the source deletion.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Move an object",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = false))
    public McpObjectBrief moveObject(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Source bucket.") String sourceBucket,
            @McpToolParam(description = "Source key.") String sourceKey,
            @McpToolParam(description = "Destination bucket.") String destinationBucket,
            @McpToolParam(description = "Destination key.") String destinationKey,
            @McpToolParam(description = "Replace the destination object if its key already exists.", required = false)
                    Boolean overwrite) {
        return moveObject(
                callContext.caller(),
                connectionId,
                sourceBucket,
                sourceKey,
                destinationBucket,
                destinationKey,
                overwrite);
    }

    /** {@link #moveObject} for a caller passed explicitly. */
    public McpObjectBrief moveObject(
            ToolCaller caller,
            UUID connectionId,
            String sourceBucket,
            String sourceKey,
            String destinationBucket,
            String destinationKey,
            Boolean overwrite) {
        Set<FileOperation> needed = McpObjectGuards.writing(
                Boolean.TRUE.equals(overwrite), FileOperation.OPEN, FileOperation.WRITE, FileOperation.DELETE);
        Long userId = callContext.requireOperations(caller, needed);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            requireDistinctSourceAndDestination("Moving", sourceBucket, sourceKey, destinationBucket, destinationKey);
            StorageGateway gw = callContext.authorize(caller, needed, connectionId, sourceBucket);
            // Before the copy: the source deletion below is unconditional, so checking after
            // would clobber the destination and then destroy the source.
            // Without Replace and delete the gateway refuses a taken name on the copy itself.
            if (callContext.allows(caller, FileOperation.REPLACE)) {
                McpObjectGuards.requireAbsentUnlessOverwriting(
                        s3Service, gw, destinationBucket, destinationKey, overwrite);
            }
            S3ObjectBrief copied = s3Service.copyObject(gw, sourceBucket, sourceKey, destinationBucket, destinationKey);
            // Sequenced here rather than through S3Service's deleteAfterCopy flag: only the
            // caller of each round trip can tell the model which one failed, and a half-done move
            // must not look like a copy that never happened.
            try {
                s3Service.deleteObject(gw, sourceBucket, sourceKey);
            } catch (StorageException e) {
                throw new McpToolException(("Copied to '%s/%s', but deleting the source '%s/%s' failed: %s The move is "
                                + "half done — both copies exist now. Retry the deletion with "
                                + "delete_object once the cause is fixed.")
                        .formatted(
                                destinationBucket,
                                destinationKey,
                                sourceBucket,
                                sourceKey,
                                McpStorageErrors.describe(e)));
            }
            return McpObjectGuards.toBrief(copied);
        });
    }

    @McpTool(
            name = "delete_object",
            description = "Permanently deletes one object. Irreversible.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Delete an object",
                            readOnlyHint = false,
                            destructiveHint = true,
                            idempotentHint = true,
                            openWorldHint = false))
    public String deleteObject(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key.") String key) {
        return deleteObject(callContext.caller(), connectionId, bucket, key);
    }

    /** {@link #deleteObject} for a caller passed explicitly. */
    public String deleteObject(ToolCaller caller, UUID connectionId, String bucket, String key) {
        Long userId = callContext.requireOperations(caller, Set.of(FileOperation.DELETE));
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, Set.of(FileOperation.DELETE), connectionId, bucket);
            s3Service.deleteObject(gw, bucket, key);
            // Not "Deleted X": S3 answers a DELETE for a key that never existed exactly as it
            // answers a real one, so a mistyped key would be relayed as a deletion that happened.
            return "Delete request accepted for " + key;
        });
    }

    @McpTool(
            name = "delete_objects",
            description = "Permanently deletes a list of objects in one request. Irreversible. Use "
                    + "this when you already have the exact keys; delete_prefix is for a whole "
                    + "folder. Keys the provider refuses are reported and still exist — the rest "
                    + "are deleted regardless. At most "
                    + StorageGateway.MAX_DELETE_KEYS + " keys per call.",
            // Safe to repeat, unlike delete_prefix: the same key list names the same objects, so a
            // retry destroys nothing a first run did not already name.
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Delete several objects",
                            readOnlyHint = false,
                            destructiveHint = true,
                            idempotentHint = true,
                            openWorldHint = false))
    public McpBatchDeleteResult deleteObjects(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object keys to delete.") List<String> keys) {
        return deleteObjects(callContext.caller(), connectionId, bucket, keys);
    }

    /** {@link #deleteObjects} for a caller passed explicitly. */
    public McpBatchDeleteResult deleteObjects(ToolCaller caller, UUID connectionId, String bucket, List<String> keys) {
        Long userId = callContext.requireOperations(caller, Set.of(FileOperation.DELETE));
        List<String> wanted = requireDeletableKeys(keys);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, Set.of(FileOperation.DELETE), connectionId, bucket);
            List<DeleteFailure> refused = s3Service.deleteObjects(gw, bucket, wanted);
            return new McpBatchDeleteResult(
                    wanted.size() - refused.size(), refused.size(), batchDeleteNote(wanted.size(), refused));
        });
    }

    @McpTool(
            name = "copy_prefix",
            description = "Copies every object under a prefix to another prefix, keeping the "
                    + "layout below it. Both prefixes must end in '/'. Refuses to write into a "
                    + "destination that already holds objects unless overwrite is true, and copies "
                    + "one object per request - so it walks a much smaller ceiling than "
                    + "delete_prefix and says so when it stops early.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Copy a folder",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = false))
    public McpPrefixCopyResult copyPrefix(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Source bucket.") String sourceBucket,
            @McpToolParam(description = "Source prefix, must end in '/'.") String sourcePrefix,
            @McpToolParam(description = "Destination bucket.") String destinationBucket,
            @McpToolParam(
                            description = "Destination prefix, must end in '/'. Empty writes to the " + "bucket root.",
                            required = false)
                    String destinationPrefix,
            @McpToolParam(description = "Write into a destination that already holds objects.", required = false)
                    Boolean overwrite,
            McpSyncRequestContext progressContext) {
        return copyPrefix(
                callContext.caller(),
                connectionId,
                sourceBucket,
                sourcePrefix,
                destinationBucket,
                destinationPrefix,
                overwrite,
                progressContext);
    }

    /** {@link #copyPrefix} for a caller passed explicitly. */
    public McpPrefixCopyResult copyPrefix(
            ToolCaller caller,
            UUID connectionId,
            String sourceBucket,
            String sourcePrefix,
            String destinationBucket,
            String destinationPrefix,
            Boolean overwrite,
            McpSyncRequestContext progressContext) {
        Set<FileOperation> needed = McpObjectGuards.writing(
                Boolean.TRUE.equals(overwrite), FileOperation.LIST, FileOperation.OPEN, FileOperation.WRITE);
        Long userId = callContext.requireOperations(caller, needed);
        return McpStorageErrors.mapped(
                userId,
                connectionId,
                () -> copyUnder(
                        caller,
                        needed,
                        connectionId,
                        prefixCopyRequest(sourceBucket, sourcePrefix, destinationBucket, destinationPrefix, false),
                        overwrite,
                        progressContext));
    }

    @McpTool(
            name = "move_prefix",
            description = "Copies every object under a prefix to another prefix and then deletes "
                    + "each source. Irreversible. Both prefixes must end in '/'. Each object is "
                    + "copied before its source goes, so a failure leaves the object rather than "
                    + "losing it - but a run that stops part-way leaves the folder split across "
                    + "both places. Call stat_prefix first and show the user what will move.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Move a folder",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = false))
    public McpPrefixCopyResult movePrefix(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Source bucket.") String sourceBucket,
            @McpToolParam(description = "Source prefix, must end in '/'.") String sourcePrefix,
            @McpToolParam(description = "Destination bucket.") String destinationBucket,
            @McpToolParam(
                            description = "Destination prefix, must end in '/'. Empty writes to the " + "bucket root.",
                            required = false)
                    String destinationPrefix,
            @McpToolParam(description = "Write into a destination that already holds objects.", required = false)
                    Boolean overwrite,
            McpSyncRequestContext progressContext) {
        return movePrefix(
                callContext.caller(),
                connectionId,
                sourceBucket,
                sourcePrefix,
                destinationBucket,
                destinationPrefix,
                overwrite,
                progressContext);
    }

    /** {@link #movePrefix} for a caller passed explicitly. */
    public McpPrefixCopyResult movePrefix(
            ToolCaller caller,
            UUID connectionId,
            String sourceBucket,
            String sourcePrefix,
            String destinationBucket,
            String destinationPrefix,
            Boolean overwrite,
            McpSyncRequestContext progressContext) {
        Set<FileOperation> needed = McpObjectGuards.writing(
                Boolean.TRUE.equals(overwrite),
                FileOperation.LIST,
                FileOperation.OPEN,
                FileOperation.WRITE,
                FileOperation.DELETE);
        Long userId = callContext.requireOperations(caller, needed);
        return McpStorageErrors.mapped(
                userId,
                connectionId,
                () -> copyUnder(
                        caller,
                        needed,
                        connectionId,
                        prefixCopyRequest(sourceBucket, sourcePrefix, destinationBucket, destinationPrefix, true),
                        overwrite,
                        progressContext));
    }

    /**
     * Both prefix mutations, which differ only in the operations they need and whether the source goes.
     * The gateway is opened on the source bucket; a destination in another bucket is reached
     * through the same client and is bounded by the same grant, since {@code ScopedStorageGateway}
     * checks both ends of a copy.
     */
    private McpPrefixCopyResult copyUnder(
            ToolCaller caller,
            Set<FileOperation> needed,
            UUID connectionId,
            PrefixCopy request,
            Boolean overwrite,
            McpSyncRequestContext progressContext) {
        StorageGateway gw = callContext.authorize(caller, needed, connectionId, request.sourceBucket());
        requireTheSourceCanBeRemoved(gw, request);
        requireRoomAtTheDestination(gw, request, overwrite);
        McpProgress progress = McpProgress.of(progressContext, request.move() ? "objects moved" : "objects copied");
        try {
            PrefixCopyResult result =
                    s3Service.copyObjectsByPrefixPaged(gw, request, copyPrefixMaxObjects, progress::advance);
            return new McpPrefixCopyResult(
                    result.copied(), result.undeleted().size(), result.truncated(), copyNote(request, result));
        } catch (PartialPrefixCopyException e) {
            throw new McpToolException(stoppedPartWay(request, e));
        }
    }

    /**
     * What the answer may claim about the sources. A page's sources go only after every copy in it
     * has landed, so a failure part-way through a page has removed nothing from that page — and at
     * the shipped ceiling one page is the whole run. Saying "their sources are gone" there would
     * report a folder destroyed that is still entirely in place.
     */
    private static String stoppedPartWay(PrefixCopy request, PartialPrefixCopyException e) {
        String sources = !request.move()
                ? "Their sources are untouched."
                : "%d source objects were removed; the rest are still under '%s'."
                        .formatted(e.getSourcesDeleted(), request.sourcePrefix());
        return ("Copied %d objects from '%s' to '%s' before the run stopped: %s %s Call stat_prefix "
                        + "on both prefixes to see where it got to before retrying.")
                .formatted(
                        e.getCopied(),
                        request.sourcePrefix(),
                        request.destinationPrefix(),
                        McpStorageErrors.describeRunFailure(e.getRunCause()),
                        sources);
    }

    /**
     * A move deletes through the same gateway it copies through, and the two need different levels:
     * a share at WRITE copies happily and is refused at the first delete. Asked before anything is
     * written, because that refusal lands after the page's copies have landed — an unchecked move
     * would duplicate the whole folder onto the owner's bill and then report a permission error
     * with no mention of what it had written.
     */
    private static void requireTheSourceCanBeRemoved(StorageGateway gw, PrefixCopy request) {
        if (!request.move()) {
            return;
        }
        if (gw.permissionAt(request.sourceBucket(), request.sourcePrefix()) != SharePermission.FULL) {
            throw new McpToolException(("Moving needs permission to delete under '%s', and this connection does not "
                            + "have it. Use copy_prefix, which leaves the sources in place.")
                    .formatted(request.sourcePrefix()));
        }
    }

    private String copyNote(PrefixCopy request, PrefixCopyResult result) {
        StringBuilder note = new StringBuilder("%s %d objects from '%s' to '%s'."
                .formatted(
                        request.move() ? "Moved" : "Copied",
                        result.copied(),
                        request.sourcePrefix(),
                        request.destinationPrefix()));
        if (result.truncated()) {
            // A move's sources are gone, so the identical call continues where this one stopped. A
            // copy's are not: a repeat would start at the beginning and be refused by its own
            // destination check.
            note.append((" The %d-object limit was reached, so objects under '%s' were not %s. %s")
                    .formatted(
                            copyPrefixMaxObjects,
                            request.sourcePrefix(),
                            request.move() ? "moved" : "copied",
                            request.move()
                                    ? "Call it again to continue - the objects already moved are no "
                                            + "longer under the source prefix."
                                    : "Run it again on the sub-folders rather than repeating this "
                                            + "call, which would start from the beginning."));
        }
        if (!result.undeleted().isEmpty()) {
            note.append((" %d source object(s) were copied but the provider would not delete them, "
                            + "so they exist in both places: %s.")
                    .formatted(result.undeleted().size(), namedRefusals(result.undeleted())));
        }
        if (result.foldersLeft()) {
            note.append(EMPTY_FOLDERS_LEFT);
        }
        return note.toString();
    }

    /**
     * One listing, not one HEAD per object: a per-key check would double the requests of the whole
     * run to answer a question about the folder. The cost is that a key written after this check
     * can still be overwritten — the same window {@code create_upload_link} documents.
     */
    private static void requireRoomAtTheDestination(StorageGateway gw, PrefixCopy request, Boolean overwrite) {
        if (Boolean.TRUE.equals(overwrite)) {
            return;
        }
        // Two, because the first may be the folder marker: a console-created folder is a zero-byte
        // object keyed exactly as the prefix, and refusing on it would call an empty folder occupied
        // and offer overwrite=true - which switches the check off for every real key in the run.
        ObjectPage occupied = gw.listPage(request.destinationBucket(), request.destinationPrefix(), null, 2, null);
        occupied.objects().stream()
                .map(S3ObjectBrief::getKey)
                .filter(key -> !key.equals(request.destinationPrefix()))
                .findFirst()
                .ifPresent(key -> {
                    throw new McpToolException(("'%s' already holds objects, e.g. '%s'. Pass overwrite=true to write "
                                    + "into it anyway - objects there with the same keys would be "
                                    + "replaced, and that cannot be undone.")
                            .formatted(request.destinationPrefix(), key));
                });
    }

    /**
     * Both ends validated before anything is opened. A destination inside the source is refused
     * rather than walked: the walk would keep finding the objects it had just written.
     */
    private static PrefixCopy prefixCopyRequest(
            String sourceBucket,
            String sourcePrefix,
            String destinationBucket,
            String destinationPrefix,
            boolean move) {
        // Not requirePrefixScopedToAFolder: its refusal is worded for a delete, and these two do
        // not delete the objects it would be talking about.
        if (sourcePrefix == null || sourcePrefix.isBlank() || "/".equals(sourcePrefix)) {
            throw new McpToolException(
                    "A non-empty source prefix is required - name the folder to " + "take, not the whole bucket.");
        }
        if (!sourcePrefix.endsWith("/")) {
            throw new McpToolException(("'%s' must end in '/' to scope this to a folder - prefix matching is a "
                            + "literal string match, so without the slash this would also take "
                            + "unrelated siblings, e.g. '%s-archive/...'.")
                    .formatted(sourcePrefix, sourcePrefix));
        }
        String destination = destinationPrefix == null ? "" : destinationPrefix;
        if (!destination.isEmpty() && !destination.endsWith("/")) {
            throw new McpToolException(
                    "'%s' must end in '/' to name a folder, or be empty for the bucket root.".formatted(destination));
        }
        PrefixCopy request = new PrefixCopy(sourceBucket, sourcePrefix, destinationBucket, destination, move);
        if (request.prefixesOverlap()) {
            throw new McpToolException(("'%s' and '%s' are nested in the same bucket, so the run would write keys it "
                            + "is still walking - and a key it had already listed could be replaced "
                            + "and then deleted. Use a prefix outside the source, or another bucket.")
                    .formatted(destination, sourcePrefix));
        }
        return request;
    }

    @McpTool(
            name = "delete_prefix",
            description = "Permanently deletes EVERY object under a prefix. The prefix must end in "
                    + "'/' — a bare prefix like 'old-logs' would also match unrelated siblings like "
                    + "'old-logs-archive/...'. Call list_objects first and show the user what will be "
                    + "deleted before calling this.",
            // No idempotentHint, unlike delete_object: a truncated run leaves objects behind, so
            // repeating the identical call deletes the NEXT batch — a retry destroys more data.
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Delete a folder",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = false))
    public McpDeleteResult deletePrefix(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Key prefix to delete, must end in '/', e.g. 'old-logs/'.") String keyPrefix,
            McpSyncRequestContext progressContext) {
        return deletePrefix(callContext.caller(), connectionId, bucket, keyPrefix, progressContext);
    }

    /** {@link #deletePrefix} for a caller passed explicitly. */
    public McpDeleteResult deletePrefix(
            ToolCaller caller,
            UUID connectionId,
            String bucket,
            String keyPrefix,
            McpSyncRequestContext progressContext) {
        Long userId = callContext.requireOperations(caller, DELETING_A_FOLDER);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            requirePrefixScopedToAFolder(keyPrefix);
            StorageGateway gw = callContext.authorize(caller, DELETING_A_FOLDER, connectionId, bucket);
            DeleteResult result;
            try {
                result = s3Service.deleteObjectsByPrefixPaged(
                        gw,
                        bucket,
                        keyPrefix,
                        deletePrefixMaxObjects,
                        McpProgress.of(progressContext, "objects deleted")::advance);
            } catch (PartialDeleteException e) {
                // Objects are already gone, and the count is the only recoverable fact about how
                // much of the prefix survived.
                throw new McpToolException(("Deleted %d objects under '%s', then the run stopped: %s "
                                + "Objects under the prefix remain — call list_objects to see what "
                                + "is left.")
                        .formatted(e.getDeleted(), keyPrefix, McpStorageErrors.describe(e.getStorageCause())));
            }
            // Refusals are reported rather than thrown: the run deleted everything else, and a
            // model told only "it failed" would have no way to know which half.
            return new McpDeleteResult(
                    result.deleted(), result.failures().size(), result.truncated(), noteFor(result, keyPrefix));
        });
    }

    private String noteFor(DeleteResult result, String keyPrefix) {
        StringBuilder note = new StringBuilder("Deleted %d objects under '%s'.".formatted(result.deleted(), keyPrefix));
        if (result.truncated()) {
            note.append(" The %d-object limit was reached — objects under the prefix remain."
                    .formatted(deletePrefixMaxObjects));
        }
        if (!result.failures().isEmpty()) {
            note.append(" %d object(s) were refused by the storage provider and still exist: %s."
                    .formatted(result.failures().size(), namedRefusals(result.failures())));
        }
        if (result.foldersLeft()) {
            note.append(EMPTY_FOLDERS_LEFT);
        }
        return note.toString();
    }

    /**
     * The batch answer says how many keys the provider took, not how many objects went: S3 accepts
     * a key that never existed exactly as it accepts a real one. Same reason {@code delete_object}
     * reports an accepted request rather than a deletion.
     */
    private static String batchDeleteNote(int asked, List<DeleteFailure> refused) {
        if (refused.isEmpty()) {
            return ("The provider accepted the delete for all %d keys. It answers the same way for "
                            + "a key that never existed, so this is not proof %d objects were removed.")
                    .formatted(asked, asked);
        }
        return "The provider accepted %d of %d keys. It refused %d, which still exist: %s."
                .formatted(asked - refused.size(), asked, refused.size(), namedRefusals(refused));
    }

    /** Names the first few and counts the rest: a prefix can be refused by the thousand, and a
     *  note the model relays verbatim must not become a wall of keys. */
    private static String namedRefusals(List<DeleteFailure> refused) {
        String named = refused.stream()
                .limit(NAMED_REFUSALS)
                .map(failure -> "'%s' (%s)".formatted(failure.key(), failure.code()))
                .collect(Collectors.joining(", "));
        return refused.size() > NAMED_REFUSALS ? named + ", and others" : named;
    }

    /**
     * S3 sends one {@code DeleteObjects} per call and caps it at 1000 keys, so a longer list is
     * refused rather than split: half a delete reported as a whole one is the worse answer.
     */
    private static List<String> requireDeletableKeys(List<String> keys) {
        if (keys == null || keys.isEmpty()) {
            throw new McpToolException("Give at least one key to delete.");
        }
        if (keys.size() > StorageGateway.MAX_DELETE_KEYS) {
            throw new McpToolException(("%d keys is more than the %d one request may carry. Split the list, or use "
                            + "delete_prefix if they share a folder.")
                    .formatted(keys.size(), StorageGateway.MAX_DELETE_KEYS));
        }
        if (keys.stream().anyMatch(key -> key == null || key.isBlank())) {
            throw new McpToolException("A key in the list is empty.");
        }
        return List.copyOf(keys);
    }

    /**
     * An edit that names nothing would rewrite the object — a new last-modified time — to no end.
     * A blank name in {@code remove} would NPE inside the merge and reach the model as an
     * unexplained storage failure, which is the one answer it cannot act on.
     */
    private static void requireUsableMetadataChange(Map<String, String> set, List<String> remove) {
        if ((set == null || set.isEmpty()) && (remove == null || remove.isEmpty())) {
            throw new McpToolException(
                    "Nothing to change: pass set, remove, or both. To clear one entry, name it in " + "remove.");
        }
        if (remove != null && remove.stream().anyMatch(name -> name == null || name.isBlank())) {
            throw new McpToolException("A name in remove is empty.");
        }
    }

    /**
     * {@code "old-logs"} is a valid S3 prefix but also matches {@code "old-logs-archive/..."}.
     * Refused rather than silently rewritten to {@code "old-logs/"}, which could turn a real match
     * into a no-op. The cost is that a non-folder shared-prefix delete is unreachable here.
     */
    private static void requirePrefixScopedToAFolder(String keyPrefix) {
        if (keyPrefix == null || keyPrefix.isBlank() || "/".equals(keyPrefix)) {
            throw new McpToolException("A non-empty prefix is required — refusing to delete the whole bucket.");
        }
        if (!keyPrefix.endsWith("/")) {
            // Parenthesised: `"a" + "b".formatted(x)` binds the call to the LAST literal only,
            // which once shipped the first placeholder to the model as a literal %s.
            throw new McpToolException(("'%s' must end in '/' to scope this to a folder — prefix matching is a "
                            + "literal string match, so without the slash this would also delete "
                            + "unrelated siblings, e.g. '%s-archive/...'.")
                    .formatted(keyPrefix, keyPrefix));
        }
    }

    /**
     * A move onto its own source destroys the object: the copy writes the key, then the source
     * deletion removes what it just wrote — and the overwrite guard's advice ("pass
     * overwrite=true") walks the caller straight into it. Hence this runs first.
     *
     * <p>{@code copy_object} refuses the same shape even though it cannot lose data: what it does
     * instead is backend-dependent (a no-op on MinIO-family backends, {@code InvalidRequest} on
     * real AWS), and one predictable refusal beats two different right answers.
     */
    private static void requireDistinctSourceAndDestination(
            String verb, String sourceBucket, String sourceKey, String destinationBucket, String destinationKey) {
        if (sourceBucket.equals(destinationBucket) && sourceKey.equals(destinationKey)) {
            throw new McpToolException(("%s '%s/%s' onto itself is not a valid operation — the source and the "
                            + "destination are the same object. Give the destination a different "
                            + "bucket or key.")
                    .formatted(verb, sourceBucket, sourceKey));
        }
    }

    /**
     * {@code doesObjectExist} 404s the same way for a missing bucket as for a missing key, so the
     * overwrite guard alone would sign a PUT for a bucket that does not exist — where
     * {@code write_object} fails outright. Only {@code create_upload_link} needs this; the others
     * reach the bucket for real.
     *
     * <p>Probed at the key being written, not at the bucket root: a scoped token or a prefix share
     * is refused outright at the root, which would make this tool unusable for exactly the
     * configurations that most need it.
     *
     * <p>A LIST denial counts as reachable: it proves nothing about the bucket, and a
     * least-privilege PUT-but-not-LIST credential must not lose this tool while
     * {@code write_object} keeps working for the same identity. A scope refusal is not caught
     * here — the key itself is out of bounds and the caller must be told so.
     */
    private static void requireBucketReachable(StorageGateway gw, String bucket, String key) {
        try {
            gw.listPage(bucket, key, null, 1, null);
        } catch (StorageException e) {
            // Only a denial the storage names: a bare 403 may come from a proxy in front of it.
            if (e.isAccessDenied() && e.getErrorCode() != null) {
                return;
            }
            throw e;
        }
    }

    /** The end of the too-large refusal: where large content goes instead. */
    public static final String TOO_LARGE_REMEDY = "Use create_upload_link.";

    private McpToolException tooLarge(String measured) {
        return new McpToolException("Content is too large to write inline (%s, limit %d bytes). %s"
                .formatted(measured, maxWriteBytes, TOO_LARGE_REMEDY));
    }
}
