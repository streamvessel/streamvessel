package com.streamvessel.be.mcp.tool;

import com.streamvessel.be.activity.ActivityChannel;
import com.streamvessel.be.activity.ConnectionActivityService;
import com.streamvessel.be.activity.ConnectionActor;
import com.streamvessel.be.activity.dto.ConnectionActivityEntryDto;
import com.streamvessel.be.activity.dto.ConnectionActivityPageDto;
import com.streamvessel.be.controller.dto.ObjectVersionDto;
import com.streamvessel.be.controller.dto.ObjectVersionPageDto;
import com.streamvessel.be.controller.dto.RestoredVersionDto;
import com.streamvessel.be.controller.dto.UndeleteRequest;
import com.streamvessel.be.controller.dto.UndeleteResultDto;
import com.streamvessel.be.controller.dto.VersionRestoreRequest;
import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpProperties;
import com.streamvessel.be.mcp.McpStorageErrors;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.ToolCaller;
import com.streamvessel.be.mcp.dto.McpBucketVersioning;
import com.streamvessel.be.mcp.dto.McpConnectionActivityEntry;
import com.streamvessel.be.mcp.dto.McpConnectionActivityPage;
import com.streamvessel.be.mcp.dto.McpLink;
import com.streamvessel.be.mcp.dto.McpObjectVersion;
import com.streamvessel.be.mcp.dto.McpObjectVersionContent;
import com.streamvessel.be.mcp.dto.McpObjectVersionListing;
import com.streamvessel.be.mcp.dto.McpObjectVersionMetadata;
import com.streamvessel.be.mcp.dto.McpRestoredVersion;
import com.streamvessel.be.mcp.dto.McpUndeleteResult;
import com.streamvessel.be.mcp.dto.McpVersionDeleteResult;
import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.WriteConflictException;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.storage.BucketVersioning;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.FileOperationDeniedException;
import com.streamvessel.be.service.storage.NewestEntryGuard;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.versioning.ObjectVersionService;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.McpToolParam;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

/**
 * A file's version history and the connection's activity, for AI apps: the same service the web
 * app's history dialog calls, behind the key's See history and Purge history permissions. See
 * docs/design-notes/versioning.md.
 */
@Component
public class McpVersionTools {

    static final Set<FileOperation> READING_VERSIONING = Set.of(FileOperation.LIST);
    static final Set<FileOperation> LISTING_VERSIONS = Set.of(FileOperation.LIST, FileOperation.HISTORY);
    static final Set<FileOperation> OPENING_VERSION = Set.of(FileOperation.OPEN, FileOperation.HISTORY);
    static final Set<FileOperation> RESTORING =
            Set.of(FileOperation.OPEN, FileOperation.HISTORY, FileOperation.WRITE, FileOperation.REPLACE);
    /** Each key's history is listed to find its deletions; a "null" marker also needs DELETE, which the gateway asks. */
    static final Set<FileOperation> UNDELETING =
            Set.of(FileOperation.LIST, FileOperation.HISTORY, FileOperation.WRITE, FileOperation.REPLACE);

    static final Set<FileOperation> PURGING = Set.of(FileOperation.HISTORY, FileOperation.PURGE);
    static final Set<FileOperation> READING_ACTIVITY = Set.of(FileOperation.LIST, FileOperation.HISTORY);

    /** Keys one undelete_objects call takes; each costs its own listing. */
    static final int MAX_UNDELETE_KEYS = 100;

    /** Said wherever an answer could otherwise read as "there is no history". */
    static final String AZURE_MAY_KEEP_NONE = "Azure does not tell whether this storage account keeps versions, and "
            + "it keeps nothing of a file overwritten or deleted while versioning is off.";

    static final String NO_VERSIONS_KEPT = "This storage keeps no old versions of files, so there is no history to "
            + "read and no deleted file to bring back here. Nothing was changed; retrying will not help.";

    static final String AZURE_NOT_AN_OLD_VERSION = "On Azure only an old version can be deleted forever, and that is "
            + "the current file or a deletion. Nothing was deleted.";

    static final String AZURE_MAY_NOT_PURGE = "Azure did not allow it: a connection with a SAS token needs the Delete "
            + "version permission (x) in it. Only the connection's owner can change the token. Nothing was deleted.";

    static final String RECIPIENT_ACTIVITY_REFUSAL = "Only the connection's owner can read its activity. "
            + "This connection was shared with the user, and its record shows what other people did.";

    static final String SCOPED_ACTIVITY_REFUSAL = "This key reaches only part of the connection, and the "
            + "activity covers all of it. Only a key for the whole connection can read it.";

    static final String NEWEST_ENTRY_REFUSAL = "That is the file's newest entry, so deleting it forever "
            + "deletes or changes the file itself: it also needs what deleting the file needs here (Replace "
            + "and delete), or for a delete marker what writing it back needs (Write and Replace and delete). "
            + "Nothing was deleted.";

    private final McpCallContext callContext;
    private final ObjectVersionService objectVersionService;
    private final ConnectionActivityService connectionActivityService;
    private final ObjectReader objectReader;
    private final S3Service s3Service;
    private final McpProperties.Link link;
    private final McpProperties.Listing listing;

    public McpVersionTools(
            McpCallContext callContext,
            ObjectVersionService objectVersionService,
            ConnectionActivityService connectionActivityService,
            ObjectReader objectReader,
            S3Service s3Service,
            McpProperties properties) {
        this.callContext = callContext;
        this.objectVersionService = objectVersionService;
        this.connectionActivityService = connectionActivityService;
        this.objectReader = objectReader;
        this.s3Service = s3Service;
        this.link = properties.link();
        this.listing = properties.list();
    }

    @McpTool(
            name = "get_bucket_versioning",
            description = "Whether a bucket keeps old versions: ON, SUSPENDED (history from before stays, "
                    + "but each new write replaces the file and keeps no copy of the old one), NEVER_ON, NOT_SUPPORTED, "
                    + "or NOT_REPORTED (Azure, which does not tell: treat a change as final). Also "
                    + "reports the most this key may do with history in the bucket: NONE, SEE or PURGE "
                    + "(a folder can allow less). Call it "
                    + "before deleting or overwriting: on a versioned bucket deleted objects can be "
                    + "restored with undelete_objects.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Get bucket versioning",
                            readOnlyHint = true,
                            destructiveHint = false,
                            idempotentHint = true,
                            openWorldHint = false))
    public McpBucketVersioning getBucketVersioning(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket) {
        return getBucketVersioning(callContext.caller(), connectionId, bucket);
    }

    /** {@link #getBucketVersioning} for a caller passed explicitly. */
    public McpBucketVersioning getBucketVersioning(ToolCaller caller, UUID connectionId, String bucket) {
        Long userId = callContext.requireOperations(caller, READING_VERSIONING);
        requireBucket(bucket);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            ConnectionAccess access = callContext.authorizeConnection(caller, READING_VERSIONING, connectionId);
            StorageGateway gw = callContext.gatewayFor(caller, access, bucket);
            BucketVersioning status = statusOf(gw, bucket);
            HistoryAccess history =
                    status == BucketVersioning.NOT_SUPPORTED ? HistoryAccess.NONE : gw.highestHistoryIn(bucket);
            return new McpBucketVersioning(
                    bucket, status.name(), history.name(), versioningNote(status, history, isAzure(access)));
        });
    }

    private static BucketVersioning statusOf(StorageGateway gw, String bucket) {
        try {
            return gw.getBucketVersioning(bucket);
        } catch (StorageException e) {
            if (e.isNotImplemented()) {
                return BucketVersioning.NOT_SUPPORTED;
            }
            throw e;
        }
    }

    private static boolean isAzure(ConnectionAccess access) {
        return ConnectorGuard.isAzure(access.connection());
    }

    private static String versioningNote(BucketVersioning status, HistoryAccess history, boolean azure) {
        String state =
                switch (status) {
                    case ON ->
                        "Every overwrite and delete keeps the old version; deleted objects can be restored "
                                + "with undelete_objects.";
                    case SUSPENDED ->
                        "Versions from before versioning was suspended are kept, but each new write or "
                                + "delete replaces the file and keeps no copy of the old one.";
                    case NEVER_ON -> "Overwrites and deletes cannot be undone here.";
                    case NOT_SUPPORTED ->
                        azure
                                ? "This storage account has a hierarchical namespace, and Azure keeps no old versions "
                                        + "in one: no tool here can undo an overwrite or a delete. If soft delete is "
                                        + "on, deleted files can be brought back for some days, in the Azure portal only."
                                : "This storage keeps no versions; overwrites and deletes cannot be undone.";
                    case NOT_REPORTED ->
                        AZURE_MAY_KEEP_NONE + " So treat an overwrite or a delete as final, unless the user knows that "
                                + "versioning is on: it is set for the whole account in the Azure portal. Where it is "
                                + "on, deleted files can be restored with undelete_objects.";
                };
        if (status == BucketVersioning.NOT_SUPPORTED || status == BucketVersioning.NEVER_ON) {
            return state;
        }
        String held =
                switch (history) {
                    case NONE ->
                        " This key cannot see history; the user can give an AI app See history on the AI "
                                + "apps page.";
                    case SEE ->
                        " This key may see and restore history in this bucket, at least in some folders, but "
                                + "not delete versions forever.";
                    case PURGE -> " This key may also delete versions forever, at least in some folders.";
                };
        return state + held;
    }

    @McpTool(
            name = "list_object_versions",
            description = "Lists the history of one file (key) or of everything under a prefix, newest "
                    + "first, one page at a time: each version with its versionId, date, size and "
                    + "whether it is the latest, and delete markers, which are deletions. A file whose "
                    + "latest entry is a delete marker is deleted; undelete_objects brings it back. Pass "
                    + "nextKeyMarker and nextVersionIdMarker back for the next page. versionId \"null\" "
                    + "is a version written before versioning was on. On Azure read the note: an empty or "
                    + "short list does not show that a file has no history.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "List versions",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpObjectVersionListing listObjectVersions(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "One file's full key. Give this or prefix.", required = false) String key,
            @McpToolParam(
                            description = "A folder prefix ending in '/', or empty for the bucket. Give this or key.",
                            required = false)
                    String prefix,
            @McpToolParam(
                            description = "With a prefix, list every depth below it instead of one folder level.",
                            required = false)
                    Boolean recursive,
            @McpToolParam(description = "Max entries (default 100, max 500).", required = false) Integer pageSize,
            @McpToolParam(description = "nextKeyMarker from the previous page.", required = false) String keyMarker,
            @McpToolParam(description = "nextVersionIdMarker from the previous page.", required = false)
                    String versionIdMarker) {
        return listObjectVersions(
                callContext.caller(),
                connectionId,
                bucket,
                key,
                prefix,
                recursive,
                pageSize,
                keyMarker,
                versionIdMarker);
    }

    /** {@link #listObjectVersions} for a caller passed explicitly. */
    public McpObjectVersionListing listObjectVersions(
            ToolCaller caller,
            UUID connectionId,
            String bucket,
            String key,
            String prefix,
            Boolean recursive,
            Integer pageSize,
            String keyMarker,
            String versionIdMarker) {
        Long userId = callContext.requireOperations(caller, LISTING_VERSIONS);
        requireBucket(bucket);
        boolean byKey = key != null && !key.isBlank();
        if (byKey == (prefix != null)) {
            throw new McpToolException("Give either key, for one file's history, or prefix, for a folder's.");
        }
        if (isBlank(keyMarker) && !isBlank(versionIdMarker)) {
            throw new McpToolException("versionIdMarker goes with the keyMarker of the same page.");
        }
        int size = listing.clamp(pageSize);
        String delimiter = Boolean.TRUE.equals(recursive) ? null : "/";
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            ConnectionAccess access = callContext.authorizeConnection(caller, LISTING_VERSIONS, connectionId);
            StorageGateway gw = callContext.gatewayFor(caller, access, bucket);
            ObjectVersionPageDto page = whereVersionsAreKept(() -> objectVersionService.listVersions(
                    gw, bucket, key, prefix, delimiter, keyMarker, versionIdMarker, size));
            return new McpObjectVersionListing(
                    page.versions().stream().map(McpVersionTools::toVersion).toList(),
                    page.folders(),
                    page.nextKeyMarker(),
                    page.nextVersionIdMarker(),
                    page.nextKeyMarker() != null,
                    isAzure(access) ? azureListingNote(page.versions(), byKey) : null);
        });
    }

    /** A storage without versions answers 501 to the listing, which a model would read as a fault. */
    private static <T> T whereVersionsAreKept(Supplier<T> call) {
        try {
            return call.get();
        } catch (StorageException e) {
            if (e.isNotImplemented()) {
                throw new McpToolException(NO_VERSIONS_KEPT);
            }
            throw e;
        }
    }

    private static String azureListingNote(List<ObjectVersionDto> entries, boolean byKey) {
        StringBuilder note = new StringBuilder(AZURE_MAY_KEEP_NONE)
                .append(" So an empty or short list does not show that there was nothing more.");
        if (byKey
                && entries.stream()
                        .anyMatch(entry ->
                                entry.latest() && NewestEntryGuard.NULL_VERSION_ID.equals(entry.versionId()))) {
            note.append(" The current file was saved while versioning was off.");
        }
        if (!byKey) {
            note.append(" Under a prefix each file shows its current version only, or its deletion and the newest "
                    + "version: list one file by key for all it has.");
        }
        if (entries.stream().anyMatch(ObjectVersionDto::deleteMarker)) {
            note.append(" Azure does not record when a file was deleted.");
        }
        return note.toString();
    }

    private static McpObjectVersion toVersion(ObjectVersionDto entry) {
        return new McpObjectVersion(
                entry.key(),
                entry.versionId(),
                entry.latest(),
                entry.deleteMarker(),
                entry.size(),
                McpObjectTools.toInstant(entry.lastModified()),
                entry.etag(),
                entry.storageClass());
    }

    @McpTool(
            name = "read_object_version",
            description = "Reads one old version of a text file, by the versionId list_object_versions "
                    + "reported. A binary version, or one past the size cap, comes back as a download "
                    + "URL or marked truncated. A delete marker has no content. read_object always "
                    + "reads the current file.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Read a version",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpObjectVersionContent readObjectVersion(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key.") String key,
            @McpToolParam(description = "The version's versionId.") String versionId,
            @McpToolParam(
                            description = "Cap the bytes this answer may carry. Only lowers the server's own ceiling.",
                            required = false)
                    Integer maxBytes) {
        return readObjectVersion(callContext.caller(), connectionId, bucket, key, versionId, maxBytes);
    }

    /** {@link #readObjectVersion} for a caller passed explicitly. */
    public McpObjectVersionContent readObjectVersion(
            ToolCaller caller, UUID connectionId, String bucket, String key, String versionId, Integer maxBytes) {
        Long userId = callContext.requireOperations(caller, OPENING_VERSION);
        requireVersion(bucket, key, versionId);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, OPENING_VERSION, connectionId, bucket);
            return objectReader.readVersion(gw, bucket, key, versionId, maxBytes);
        });
    }

    @McpTool(
            name = "create_version_download_link",
            description = "A short-lived pre-signed URL that downloads one old version of a file. Use it "
                    + "for binary or large versions instead of read_object_version.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Create a version download link",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpLink createVersionDownloadLink(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key.") String key,
            @McpToolParam(description = "The version's versionId.") String versionId,
            @McpToolParam(
                            description = "How long the URL stays valid, 1-60 minutes (default 15). Values outside "
                                    + "that range are clamped.",
                            required = false)
                    Integer expiresInMinutes) {
        return createVersionDownloadLink(callContext.caller(), connectionId, bucket, key, versionId, expiresInMinutes);
    }

    /** {@link #createVersionDownloadLink} for a caller passed explicitly. */
    public McpLink createVersionDownloadLink(
            ToolCaller caller,
            UUID connectionId,
            String bucket,
            String key,
            String versionId,
            Integer expiresInMinutes) {
        Long userId = callContext.requireOperations(caller, OPENING_VERSION);
        requireVersion(bucket, key, versionId);
        int minutes = link.clamp(expiresInMinutes);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, OPENING_VERSION, connectionId, bucket);
            int effective = gw.effectivePresignMinutes(minutes);
            return new McpLink(s3Service.getVersionLink(gw, bucket, key, versionId, effective, false), effective);
        });
    }

    @McpTool(
            name = "get_object_version_metadata",
            description = "Describes one old version without reading it: size, content type, date, "
                    + "ETag, storage class and user metadata.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Get version metadata",
                            readOnlyHint = true,
                            destructiveHint = false,
                            openWorldHint = false))
    public McpObjectVersionMetadata getObjectVersionMetadata(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key.") String key,
            @McpToolParam(description = "The version's versionId.") String versionId) {
        return getObjectVersionMetadata(callContext.caller(), connectionId, bucket, key, versionId);
    }

    /** {@link #getObjectVersionMetadata} for a caller passed explicitly. */
    public McpObjectVersionMetadata getObjectVersionMetadata(
            ToolCaller caller, UUID connectionId, String bucket, String key, String versionId) {
        Long userId = callContext.requireOperations(caller, OPENING_VERSION);
        requireVersion(bucket, key, versionId);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            StorageGateway gw = callContext.authorize(caller, OPENING_VERSION, connectionId, bucket);
            ObjectMeta meta = objectVersionService.versionMetadata(gw, bucket, key, versionId);
            return new McpObjectVersionMetadata(
                    key,
                    versionId,
                    meta.contentLength(),
                    meta.contentType(),
                    meta.lastModified(),
                    meta.eTag(),
                    meta.storageClass(),
                    meta.userMetadata());
        });
    }

    @McpTool(
            name = "restore_object_version",
            description = "Makes an old version the current file again by copying it on top. On a "
                    + "versioned bucket this keeps every version, so it is undone by restoring "
                    + "replacedVersionId; on a SUSPENDED bucket the current file is replaced and no copy of it is kept. "
                    + "Pass expectedCurrentVersionId (the latest versionId list_object_versions showed) "
                    + "so the restore is refused if the file changed since. To bring back a deleted "
                    + "file, use undelete_objects instead.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Restore a version",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = false))
    public McpRestoredVersion restoreObjectVersion(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key.") String key,
            @McpToolParam(description = "The versionId to restore.") String versionId,
            @McpToolParam(
                            description = "The versionId you saw as latest; the restore is refused if another is now.",
                            required = false)
                    String expectedCurrentVersionId,
            @McpToolParam(
                            description = "The current file's etag as you saw it; refused if it changed.",
                            required = false)
                    String expectedCurrentETag) {
        return restoreObjectVersion(
                callContext.caller(),
                connectionId,
                bucket,
                key,
                versionId,
                expectedCurrentVersionId,
                expectedCurrentETag);
    }

    /** {@link #restoreObjectVersion} for a caller passed explicitly. */
    public McpRestoredVersion restoreObjectVersion(
            ToolCaller caller,
            UUID connectionId,
            String bucket,
            String key,
            String versionId,
            String expectedCurrentVersionId,
            String expectedCurrentETag) {
        Long userId = callContext.requireOperations(caller, RESTORING);
        requireVersion(bucket, key, versionId);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            ConnectionAccess access = callContext.authorizeConnection(caller, RESTORING, connectionId);
            StorageGateway gw = callContext.gatewayFor(caller, access, bucket);
            RestoredVersionDto made;
            try {
                made = objectVersionService.restore(
                        gw,
                        actorOf(caller, access),
                        bucket,
                        new VersionRestoreRequest(key, versionId, expectedCurrentVersionId, expectedCurrentETag));
            } catch (WriteConflictException e) {
                throw new McpToolException("The file changed since you looked at it, so nothing was restored. "
                        + "Call list_object_versions for its latest version and decide again.");
            } catch (ResponseStatusException e) {
                if (e.getStatusCode().value() == HttpStatus.UNPROCESSABLE_CONTENT.value()) {
                    throw new McpToolException(e.getReason() + ". Nothing was restored.");
                }
                throw e;
            }
            return new McpRestoredVersion(
                    made.key(),
                    made.versionId(),
                    made.etag(),
                    made.size(),
                    McpObjectTools.toInstant(made.lastModified()),
                    made.restoredFromVersionId(),
                    made.replacedVersionId(),
                    restoredNote(made.replacedVersionId() != null, isAzure(access)));
        });
    }

    private static String restoredNote(boolean undoable, boolean azure) {
        if (undoable) {
            return "Restored. Restore replacedVersionId to undo it.";
        }
        return azure
                ? "Restored. There is no version id to undo to: the file was deleted, or was saved while versioning "
                        + "was off. list_object_versions shows what is kept."
                : "Restored. Nothing is left to undo to: the file was deleted, or the bucket "
                        + "is not versioning and the old current file is gone.";
    }

    @McpTool(
            name = "undelete_objects",
            description = "Brings deleted files back on a versioned bucket by removing the delete "
                    + "markers above each one's newest version. Name the files in keys, or give a "
                    + "prefix to bring back every deleted file under it, one page per call: pass "
                    + "nextKeyMarker back as keyMarker until none comes back. A file written again since, "
                    + "or with no version left, is reported and left as it is. So is one in archived: its "
                    + "newest version is in Azure's Archive tier, which cannot be copied back. Repeating a call "
                    + "changes nothing more.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Undelete files",
                            readOnlyHint = false,
                            destructiveHint = false,
                            idempotentHint = true,
                            openWorldHint = false))
    public McpUndeleteResult undeleteObjects(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(
                            description = "Full keys of deleted files, at most " + MAX_UNDELETE_KEYS
                                    + ". Give this or prefix.",
                            required = false)
                    List<String> keys,
            @McpToolParam(description = "A folder prefix ending in '/'. Give this or keys.", required = false)
                    String prefix,
            @McpToolParam(description = "With a prefix, nextKeyMarker from the previous call.", required = false)
                    String keyMarker) {
        return undeleteObjects(callContext.caller(), connectionId, bucket, keys, prefix, keyMarker);
    }

    /** {@link #undeleteObjects} for a caller passed explicitly. */
    public McpUndeleteResult undeleteObjects(
            ToolCaller caller, UUID connectionId, String bucket, List<String> keys, String prefix, String keyMarker) {
        Long userId = callContext.requireOperations(caller, UNDELETING);
        requireBucket(bucket);
        boolean byKeys = keys != null && !keys.isEmpty();
        if (byKeys == (prefix != null)) {
            throw new McpToolException("Give either keys, for named files, or prefix, for a folder.");
        }
        if (byKeys && keys.size() > MAX_UNDELETE_KEYS) {
            throw new McpToolException(
                    "%d keys is more than one call takes - at most %d.".formatted(keys.size(), MAX_UNDELETE_KEYS));
        }
        if (byKeys && keys.stream().anyMatch(McpVersionTools::isBlank)) {
            throw new McpToolException("Every key must be a full object key. Nothing was changed.");
        }
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            ConnectionAccess access = callContext.authorizeConnection(caller, UNDELETING, connectionId);
            StorageGateway gw = callContext.gatewayFor(caller, access, bucket);
            UndeleteResultDto done = whereVersionsAreKept(() -> objectVersionService.undelete(
                    gw,
                    actorOf(caller, access),
                    bucket,
                    new UndeleteRequest(
                            byKeys ? keys.stream().distinct().toList() : null, byKeys ? null : prefix, keyMarker)));
            return new McpUndeleteResult(
                    done.restored(),
                    done.nothingToRestore(),
                    done.notDeleted(),
                    done.archived(),
                    done.nextKeyMarker(),
                    undeletedNote(done, isAzure(access)));
        });
    }

    private static String undeletedNote(UndeleteResultDto done, boolean azure) {
        StringBuilder note = new StringBuilder("%d brought back, %d with no version left, %d not deleted."
                .formatted(
                        done.restored().size(),
                        done.nothingToRestore().size(),
                        done.notDeleted().size()));
        if (!done.archived().isEmpty()) {
            note.append((" %d still deleted, named in archived: the newest version is in the Archive tier, and the "
                            + "user must move it to another tier in the Azure portal first.")
                    .formatted(done.archived().size()));
        }
        if (azure && (done.restored().isEmpty() || !done.nothingToRestore().isEmpty())) {
            note.append(" ").append(AZURE_MAY_KEEP_NONE);
        }
        if (done.nextKeyMarker() != null) {
            note.append(" More of the prefix is left: call again with keyMarker.");
        }
        return note.toString();
    }

    @McpTool(
            name = "delete_object_version",
            description = "Irreversible: deletes one version or delete marker of a file forever. "
                    + "Nothing restores it. On Azure only an old version can go, not the current file or a deletion. Deleting the newest entry also deletes or changes the file "
                    + "itself, so it needs what deleting the file needs. Recorded in the connection's "
                    + "activity. Show the user the version (list_object_versions) and ask first.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "Delete a version forever",
                            readOnlyHint = false,
                            destructiveHint = true,
                            openWorldHint = false))
    public McpVersionDeleteResult deleteObjectVersion(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "Bucket name.") String bucket,
            @McpToolParam(description = "Full object key.") String key,
            @McpToolParam(description = "The versionId of the version or delete marker.") String versionId) {
        return deleteObjectVersion(callContext.caller(), connectionId, bucket, key, versionId);
    }

    /** {@link #deleteObjectVersion} for a caller passed explicitly. */
    public McpVersionDeleteResult deleteObjectVersion(
            ToolCaller caller, UUID connectionId, String bucket, String key, String versionId) {
        Long userId = callContext.requireOperations(caller, PURGING);
        requireVersion(bucket, key, versionId);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            ConnectionAccess access = callContext.authorizeConnection(caller, PURGING, connectionId);
            boolean azure = isAzure(access);
            StorageGateway gw = callContext.gatewayFor(caller, access, bucket);
            try {
                objectVersionService.purge(gw, actorOf(caller, access), bucket, key, versionId);
            } catch (FileOperationDeniedException e) {
                if (PURGING.contains(e.operation())) {
                    throw e;
                }
                // On Azure no permission would be enough.
                throw new McpToolException(azure ? AZURE_NOT_AN_OLD_VERSION : NEWEST_ENTRY_REFUSAL);
            } catch (StorageException e) {
                if (azure && "NotAnOldVersion".equals(e.getErrorCode())) {
                    throw new McpToolException(AZURE_NOT_AN_OLD_VERSION);
                }
                if (azure && "AccessDenied".equals(e.getErrorCode())) {
                    throw new McpToolException(AZURE_MAY_NOT_PURGE);
                }
                throw e;
            } catch (ResponseStatusException e) {
                if (e.getStatusCode().value() == HttpStatus.SERVICE_UNAVAILABLE.value()) {
                    throw new McpToolException(
                            "The deletion could not be recorded in the connection's activity, so nothing "
                                    + "was deleted. Try again later.");
                }
                throw e;
            }
            return new McpVersionDeleteResult(
                    key,
                    versionId,
                    azure
                            ? "Deleted forever: no tool here brings it back. If blob soft delete is on, Azure still "
                                    + "keeps it for the days set there."
                            : "Deleted forever.");
        });
    }

    @McpTool(
            name = "list_connection_activity",
            description = "The connection's activity, newest first, 50 rows a page: every restore, "
                    + "undelete and version deleted forever, versioning turned on or suspended, and "
                    + "changes to a share's History, each with when, who, whether it came through an AI "
                    + "app, the path, the version and the outcome. Pass nextBefore back as before for "
                    + "the next page. Needs List and See history, and only the connection's owner's key for the "
                    + "whole connection can read it.",
            annotations =
                    @McpTool.McpAnnotations(
                            title = "List connection activity",
                            readOnlyHint = true,
                            destructiveHint = false,
                            idempotentHint = true,
                            openWorldHint = false))
    public McpConnectionActivityPage listConnectionActivity(
            @McpToolParam(description = "Connection id from list_connections.") UUID connectionId,
            @McpToolParam(description = "nextBefore from the previous page.", required = false) Long before) {
        return listConnectionActivity(callContext.caller(), connectionId, before);
    }

    /** {@link #listConnectionActivity} for a caller passed explicitly. */
    public McpConnectionActivityPage listConnectionActivity(ToolCaller caller, UUID connectionId, Long before) {
        Long userId = callContext.requireOperations(caller, READING_ACTIVITY);
        return McpStorageErrors.mapped(userId, connectionId, () -> {
            ConnectionAccess access = callContext.authorizeConnection(caller, READING_ACTIVITY, connectionId);
            if (!access.owner()) {
                throw new McpToolException(RECIPIENT_ACTIVITY_REFUSAL);
            }
            if (!callContext.scopesOf(caller).grantFor(connectionId).isUnrestricted()) {
                throw new McpToolException(SCOPED_ACTIVITY_REFUSAL);
            }
            ConnectionActivityPageDto page = connectionActivityService.page(userId, connectionId, before, null);
            return new McpConnectionActivityPage(
                    page.entries().stream().map(McpVersionTools::toEntry).toList(), page.nextBefore());
        });
    }

    private static McpConnectionActivityEntry toEntry(ConnectionActivityEntryDto row) {
        return new McpConnectionActivityEntry(
                row.at(),
                row.actorName() != null ? row.actorName() : row.actorEmail(),
                nameOf(row.actorKind()),
                row.channel() == ActivityChannel.MCP,
                row.tokenName(),
                nameOf(row.action()),
                nameOf(row.outcome()),
                row.bucket(),
                row.key(),
                row.versionId(),
                row.versionLastModified(),
                row.recipientEmail(),
                nameOf(row.history()));
    }

    private static String nameOf(Enum<?> value) {
        return value == null ? null : value.name();
    }

    /** Who acts, as the connection's activity names them: always through an AI app, by the key's name. */
    static ConnectionActor actorOf(ToolCaller caller, ConnectionAccess access) {
        return ConnectionActor.acting(
                access, caller.userId(), ActivityChannel.MCP, caller.tokenId(), caller.tokenName());
    }

    private static void requireBucket(String bucket) {
        if (isBlank(bucket)) {
            throw new McpToolException("Name the bucket.");
        }
    }

    private static void requireVersion(String bucket, String key, String versionId) {
        requireBucket(bucket);
        if (isBlank(key) || key.endsWith("/")) {
            throw new McpToolException("Name the file by its full key; a folder has no versions of its own.");
        }
        if (isBlank(versionId)) {
            throw new McpToolException("Name the version by the versionId list_object_versions reported.");
        }
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}
