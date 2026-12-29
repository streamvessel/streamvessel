package com.streamvessel.be.service.storage;

import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.share.Grant;
import java.io.InputStream;
import java.util.Date;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Supplier;

/**
 * A {@link StorageGateway} narrowed to a {@link Grant} and to the {@link FileOperation}s the caller
 * holds. Wraps a real gateway, so a recipient drives someone else's storage without ever holding its
 * credentials, an owner whose connection carries a {@code bucketPath} cannot reach outside it
 * whatever the request says, and an MCP token does only what its file permissions allow.
 *
 * An operation is allowed where the grant's level at that key allows it and the caller holds it.
 * A caller without {@link FileOperation#REPLACE} may only create: every write first asks whether
 * the name is taken and refuses with {@link NameTakenException} if it is.
 *
 * A file's history ({@link FileOperation#HISTORY}, {@link FileOperation#PURGE}) is reached where
 * the grant's scope there holds it ({@link Grant#operationsAt}): the owner's own scope always does,
 * a share only where its owner set its History. A public link's visitor is refused every version
 * operation whatever its grant says. See docs/design-notes/versioning.md.
 *
 * Every interface method must be implemented to compile, so a new storage operation cannot
 * silently bypass the grant — it fails closed by construction. Every storage call it makes goes
 * through {@link #relay}, which masks the owner's account in the refusals a caller who is not the
 * owner reads. Only {@code permissionAt} reaches the delegate directly, and it touches no storage.
 */
public class ScopedStorageGateway implements StorageGateway {

    /**
     * Ceiling on presigned-URL lifetime for a recipient. Revoking a share cannot retract a URL
     * that was already handed out, so the sharee's copy of a link would outlive their access by its
     * whole lifetime; this bounds that window without the callers knowing.
     */
    static final int MAX_PRESIGN_MINUTES = 60;

    /** Reason on the 403 an owner gets for a request outside their connection's own scope. */
    public static final String OUT_OF_SCOPE = "OUT_OF_SCOPE";

    /** Whose storage this is. Both narrowings restrict the same way; the difference is the
     *  presign ceiling, whether bucket administration is reachable, and the refusal. */
    public enum Scoping {
        /** Someone else's connection, shared with the caller. */
        SHARE,
        /** The caller's own connection, restricted to one bucket/prefix by its {@code bucketPath}. */
        OWN_CONNECTION
    }

    private final StorageGateway delegate;
    private final Grant grant;
    /** What the caller itself may do anywhere, before the grant's level at a key. */
    private final Set<FileOperation> operations;

    private final Scoping scoping;
    private final Caller caller;

    /**
     * Who is calling, which {@code S3ClientProvider} decides when it builds the gateway. A public
     * link's visitor never reaches a file's history, and everyone but the owner reads provider
     * refusals with the owner's account masked.
     */
    public enum Caller {
        OWNER,
        SHARE_RECIPIENT,
        PUBLIC_LINK_VISITOR
    }

    /** A share recipient's view. */
    public ScopedStorageGateway(StorageGateway delegate, Grant grant) {
        this(delegate, grant, Caller.SHARE_RECIPIENT);
    }

    /**
     * A public link's visitor reads under the owner's rules (no recipient presign ceiling, no share
     * wording in refusals), but holds no history operation whatever its grant says.
     */
    public ScopedStorageGateway(StorageGateway delegate, Grant grant, Caller caller) {
        this(
                delegate,
                grant,
                caller == Caller.PUBLIC_LINK_VISITOR ? FileOperation.onCurrentFile() : FileOperation.all(),
                caller);
    }

    /** @param operations what the caller may do anywhere; the grant narrows it per key */
    public ScopedStorageGateway(StorageGateway delegate, Grant grant, Set<FileOperation> operations, Caller caller) {
        this.delegate = delegate;
        this.grant = grant;
        this.operations = Set.copyOf(operations);
        this.caller = caller;
        this.scoping = caller == Caller.SHARE_RECIPIENT ? Scoping.SHARE : Scoping.OWN_CONNECTION;
    }

    /**
     * The synthetic above-the-grant listing is one entry per scope, produced here rather than by the
     * backend, so it fits one page and has no continuation token.
     */
    @Override
    public ObjectPage listPage(String bucket, String prefix, String delimiter, int maxKeys, String continuationToken) {
        requireHeld(FileOperation.LIST);
        Optional<String> scoped = grant.listing().listablePrefix(bucket, prefix);
        if (scoped.isPresent()) {
            return relay(() -> delegate.listPage(bucket, scoped.get(), delimiter, maxKeys, continuationToken));
        }
        List<String> towardScopes = "/".equals(delimiter) ? grant.pathsTowardScopes(bucket, prefix) : List.of();
        if (!towardScopes.isEmpty()) {
            return new ObjectPage(List.of(), towardScopes, null);
        }
        // An Upload only folder takes new files but shows none, so it opens empty rather than refused.
        if (allowsAt(bucket, prefix, FileOperation.WRITE)) {
            return new ObjectPage(List.of(), List.of(), null);
        }
        throw denied();
    }

    @Override
    public ObjectPage listPageAfter(String bucket, String prefix, int maxKeys, String startAfter) {
        requireHeld(FileOperation.LIST);
        String listable = grant.listing().listablePrefix(bucket, prefix).orElseThrow(this::denied);
        return relay(() -> delegate.listPageAfter(bucket, listable, maxKeys, startAfter));
    }

    @Override
    public List<String> listKeys(String bucket, String prefix) {
        requireHeld(FileOperation.LIST);
        String listable = grant.listing().listablePrefix(bucket, prefix).orElseThrow(this::denied);
        return relay(() -> delegate.listKeys(bucket, listable));
    }

    @Override
    public String presignGet(
            String bucket, String key, int expirationMinutes, String contentDisposition, String contentType) {
        require(bucket, key, FileOperation.OPEN);
        return relay(() -> delegate.presignGet(bucket, key, cap(expirationMinutes), contentDisposition, contentType));
    }

    @Override
    public String presignPut(String bucket, String key, int expirationMinutes) {
        // An unconditional URL can replace whatever lands at the key later, so only a caller who
        // may replace gets one; anyone else asks for the create-only form below.
        require(bucket, key, FileOperation.REPLACE);
        return relay(() -> delegate.presignPut(bucket, key, cap(expirationMinutes)));
    }

    @Override
    public PresignedPut presignPut(
            String bucket, String key, int expirationMinutes, boolean ifNoneMatch, ObjectAttributes attributes) {
        require(bucket, key, FileOperation.WRITE);
        // Without REPLACE the URL is create-only whatever the caller asked, where the provider
        // honours the condition. Elsewhere only the name check holds, which the caller runs before
        // minting; signing a condition nothing keeps would claim a protection that is not there.
        boolean createOnly = ifNoneMatch
                || (!allowsAt(bucket, key, FileOperation.REPLACE)
                        && delegate.capabilities().honoursIfNoneMatch());
        return relay(() -> delegate.presignPut(bucket, key, cap(expirationMinutes), createOnly, attributes));
    }

    @Override
    public String partETag(String bucket, String key, String uploadId, int partNumber) {
        require(bucket, key, FileOperation.WRITE);
        return relay(() -> delegate.partETag(bucket, key, uploadId, partNumber));
    }

    @Override
    public String createMultipartUpload(String bucket, String key, ObjectAttributes attributes) {
        require(bucket, key, FileOperation.WRITE);
        return relay(() -> delegate.createMultipartUpload(bucket, key, attributes));
    }

    /**
     * Capped like every other presign here, which shortens a recipient's part URLs from 12 hours to
     * one. An expired part URL costs a re-presign, not a re-upload; a 12-hour write window that
     * outlives a revoked share costs rather more.
     */
    @Override
    public String presignUploadPart(String bucket, String key, String uploadId, int partNumber, int expirationMinutes) {
        require(bucket, key, FileOperation.WRITE);
        return allowsAt(bucket, key, FileOperation.REPLACE)
                ? relay(() -> delegate.presignUploadPart(bucket, key, uploadId, partNumber, cap(expirationMinutes)))
                : presignPartOfNewFile(bucket, key, uploadId, partNumber, expirationMinutes);
    }

    @Override
    public String presignPartOfNewFile(
            String bucket, String key, String uploadId, int partNumber, int expirationMinutes) {
        require(bucket, key, FileOperation.WRITE);
        return relay(() -> delegate.presignPartOfNewFile(bucket, key, uploadId, partNumber, cap(expirationMinutes)));
    }

    @Override
    public String uploadPart(String bucket, String key, String uploadId, int partNumber, byte[] content) {
        require(bucket, key, FileOperation.WRITE);
        return relay(() -> delegate.uploadPart(bucket, key, uploadId, partNumber, content));
    }

    @Override
    public String uploadPartCopy(
            String bucket,
            String key,
            String uploadId,
            int partNumber,
            String sourceBucket,
            String sourceKey,
            long firstByte,
            long lastByte) {
        return uploadPartCopy(bucket, key, uploadId, partNumber, sourceBucket, sourceKey, firstByte, lastByte, null);
    }

    @Override
    public String uploadPartCopy(
            String bucket,
            String key,
            String uploadId,
            int partNumber,
            String sourceBucket,
            String sourceKey,
            long firstByte,
            long lastByte,
            String expectedETag) {
        require(sourceBucket, sourceKey, FileOperation.OPEN);
        require(bucket, key, FileOperation.WRITE);
        return relay(() -> delegate.uploadPartCopy(
                bucket, key, uploadId, partNumber, sourceBucket, sourceKey, firstByte, lastByte, expectedETag));
    }

    /** A copy from an old version reads that version, so its source needs the history. */
    @Override
    public String uploadPartCopy(
            String bucket,
            String key,
            String uploadId,
            int partNumber,
            String sourceBucket,
            String sourceKey,
            String sourceVersionId,
            long firstByte,
            long lastByte,
            String expectedETag) {
        requireSource(sourceBucket, sourceKey, sourceVersionId);
        require(bucket, key, FileOperation.WRITE);
        return relay(() -> delegate.uploadPartCopy(
                bucket,
                key,
                uploadId,
                partNumber,
                sourceBucket,
                sourceKey,
                sourceVersionId,
                firstByte,
                lastByte,
                expectedETag));
    }

    @Override
    public CopiedObject completeMultipartUpload(String bucket, String key, String uploadId, List<MultipartPart> parts) {
        require(bucket, key, FileOperation.WRITE);
        if (nameTakenFor(bucket, key)) {
            // A retry whose first try landed is done: the object is built from these parts and the
            // provider no longer knows the upload. An upload still open with the same parts is
            // another one, and completing it would replace the file.
            if (!isResultOf(bucket, key, uploadId, parts) || isStillOpen(bucket, key, uploadId)) {
                throw new NameTakenException();
            }
            return null;
        }
        return relay(() -> delegate.completeMultipartUpload(bucket, key, uploadId, parts));
    }

    /** A completion conditioned on the revision there replaces it, so it needs REPLACE, as a PUT's {@code ifMatch} does. */
    @Override
    public CopiedObject completeMultipartUpload(
            String bucket, String key, String uploadId, List<MultipartPart> parts, String ifMatch) {
        if (ifMatch == null) {
            return completeMultipartUpload(bucket, key, uploadId, parts);
        }
        require(bucket, key, FileOperation.REPLACE);
        return relay(() -> delegate.completeMultipartUpload(bucket, key, uploadId, parts, ifMatch));
    }

    /**
     * WRITE, not DELETE: an abort discards an in-flight upload of the caller's own and cannot touch
     * an object that already exists. Requiring DELETE would strand a WRITE-scoped recipient with parts
     * they are billed for and cannot remove.
     */
    @Override
    public void abortMultipartUpload(String bucket, String key, String uploadId) {
        require(bucket, key, FileOperation.WRITE);
        relayAction(() -> delegate.abortMultipartUpload(bucket, key, uploadId));
    }

    /**
     * Filtered per returned key at WRITE, so a prefix above the grant is listed rather than
     * refused. Beside the grant is still refused. The provider's two next-markers pass through
     * untouched: a page the filter empties is still a page with a successor, and markers derived
     * from the surviving rows would end a drain early on exactly the connections the filter is for.
     */
    @Override
    public MultipartUploadPage listMultipartUploads(
            String bucket, String prefix, int maxUploads, String keyMarker, String uploadIdMarker) {
        requireHeld(FileOperation.WRITE);
        String requested = prefix == null ? "" : prefix;
        String listable = grant.listablePrefix(bucket, requested)
                .orElseGet(() -> grant.pathsTowardScopes(bucket, requested).isEmpty() ? denied(requested) : requested);
        MultipartUploadPage page =
                relay(() -> delegate.listMultipartUploads(bucket, listable, maxUploads, keyMarker, uploadIdMarker));
        return new MultipartUploadPage(
                page.uploads().stream()
                        .filter(upload -> allowsAt(bucket, upload.key(), FileOperation.WRITE))
                        .filter(upload -> sharedForListing(bucket, upload.key()))
                        .toList(),
                page.truncated(),
                page.nextKeyMarker(),
                page.nextUploadIdMarker());
    }

    /**
     * Whether the grant's level at the key lets its holder see what is there. An Upload only share
     * does not, so its holder never learns another uploader's keys or upload ids. A key's file
     * permissions are not asked: a write-only key on the owner's connection still finds its own
     * abandoned uploads, which are billed until aborted.
     */
    private boolean sharedForListing(String bucket, String key) {
        return FileOperation.allowedBy(grant.effectivePermission(bucket, key)).contains(FileOperation.LIST);
    }

    /** Typed so it can sit in an {@code orElseGet}. */
    private String denied(String prefix) {
        throw denied();
    }

    @Override
    public List<UploadedPart> listParts(String bucket, String key, String uploadId) {
        require(bucket, key, FileOperation.WRITE);
        return relay(() -> delegate.listParts(bucket, key, uploadId));
    }

    /**
     * The "name is free" check before a write. Answers only yes or no, which a caller who may list
     * could learn by listing and one who may write by trying, so any of the three allows it.
     */
    @Override
    public boolean doesObjectExist(String bucket, String key) {
        List<FileOperation> asking = List.of(FileOperation.OPEN, FileOperation.LIST, FileOperation.WRITE);
        if (asking.stream().noneMatch(operation -> allowsAt(bucket, key, operation))) {
            // A caller who holds one of them somewhere is outside its places here, not short of a permission.
            if (asking.stream().anyMatch(operations::contains)) {
                throw denied();
            }
            requireHeld(FileOperation.OPEN);
        }
        return relay(() -> delegate.doesObjectExist(bucket, key));
    }

    @Override
    public StoredObjectContent getObject(String bucket, String key) {
        require(bucket, key, FileOperation.OPEN);
        return relay(() -> delegate.getObject(bucket, key));
    }

    @Override
    public StoredObjectContent getObject(String bucket, String key, String expectedETag) {
        require(bucket, key, FileOperation.OPEN);
        return relay(() -> delegate.getObject(bucket, key, expectedETag));
    }

    @Override
    public StoredObjectContent getObjectRange(String bucket, String key, long start, long end) {
        require(bucket, key, FileOperation.OPEN);
        return relay(() -> delegate.getObjectRange(bucket, key, start, end));
    }

    @Override
    public StoredObjectContent getObjectRange(String bucket, String key, long start, long end, String expectedETag) {
        require(bucket, key, FileOperation.OPEN);
        return relay(() -> delegate.getObjectRange(bucket, key, start, end, expectedETag));
    }

    @Override
    public String putObject(
            String bucket,
            String key,
            InputStream content,
            ObjectAttributes attributes,
            long contentLength,
            String ifMatch) {
        if (ifMatch != null) {
            // Replaces the revision it names, so it is a replace whatever the key held.
            require(bucket, key, FileOperation.REPLACE);
        } else {
            require(bucket, key, FileOperation.WRITE);
            requireNameFreeUnlessReplacing(bucket, key);
        }
        return relay(() -> delegate.putObject(bucket, key, content, attributes, contentLength, ifMatch));
    }

    @Override
    public void deleteObject(String bucket, String key) {
        require(bucket, key, FileOperation.DELETE);
        relayAction(() -> delegate.deleteObject(bucket, key));
    }

    /**
     * A key outside the grant is a 403 for the whole call, not a {@link DeleteFailure} row: refusals
     * in the return value describe what the *backend* declined, and folding an authorization denial
     * into them would report "partly deleted, some keys failed" where nothing was ever permitted.
     */
    @Override
    public BulkDeleteResponse bulkDelete(String bucket, List<String> keys) {
        keys.forEach(key -> require(bucket, key, FileOperation.DELETE));
        return relay(() -> delegate.bulkDelete(bucket, keys));
    }

    @Override
    public String deleteEmptyFolders(String bucket, String prefix, String resume) {
        require(bucket, prefix, FileOperation.DELETE);
        return relay(() -> delegate.deleteEmptyFolders(bucket, prefix, resume));
    }

    @Override
    public List<String> deleteEmptiedFolders(String bucket, List<String> folders) {
        folders.forEach(folder -> require(bucket, folder, FileOperation.DELETE));
        return relay(() -> delegate.deleteEmptiedFolders(bucket, folders));
    }

    @Override
    public List<BucketInfo> listBuckets() {
        List<BucketInfo> buckets = relay(delegate::listBuckets);
        return grant.grantedBuckets()
                .map(granted -> buckets.stream()
                        .filter(bucket -> granted.contains(bucket.name()))
                        .toList())
                .orElse(buckets);
    }

    @Override
    public void headBucket(String bucket) {
        requireBucketAdmin(bucket);
        relayAction(() -> delegate.headBucket(bucket));
    }

    /**
     * Refused to any narrowed view, which reaches at most the buckets it names, never a new one. An
     * owner's key with no scope is not narrowed by place, and creates as the owner would.
     */
    @Override
    public void createBucket(String bucket, String locationConstraint) {
        if (!reachesEveryBucket()) {
            throw denied();
        }
        relayAction(() -> delegate.createBucket(bucket, locationConstraint));
    }

    @Override
    public ObjectMeta getObjectMetadata(String bucket, String key) {
        require(bucket, key, FileOperation.OPEN);
        return relay(() -> delegate.getObjectMetadata(bucket, key));
    }

    /** A fact about one object, like its HEAD: the listing it comes from never leaves the gateway. */
    @Override
    public String listedStorageClass(String bucket, String key) {
        require(bucket, key, FileOperation.OPEN);
        return relay(() -> delegate.listedStorageClass(bucket, key));
    }

    @Override
    public void replaceObjectMetadata(
            String bucket,
            String key,
            Map<String, String> userMetadata,
            Map<String, Object> headers,
            String storageClass) {
        require(bucket, key, FileOperation.REPLACE);
        relayAction(() -> delegate.replaceObjectMetadata(bucket, key, userMetadata, headers, storageClass));
    }

    @Override
    public Date copyObject(String sourceBucket, String sourceKey, String destinationBucket, String destinationKey) {
        require(sourceBucket, sourceKey, FileOperation.OPEN);
        require(destinationBucket, destinationKey, FileOperation.WRITE);
        requireNameFreeUnlessReplacing(destinationBucket, destinationKey);
        return relay(() -> delegate.copyObject(sourceBucket, sourceKey, destinationBucket, destinationKey));
    }

    @Override
    public Date copyObject(
            String sourceBucket,
            String sourceKey,
            String destinationBucket,
            String destinationKey,
            String storageClass,
            String expectedETag) {
        require(sourceBucket, sourceKey, FileOperation.OPEN);
        require(destinationBucket, destinationKey, FileOperation.WRITE);
        requireNameFreeUnlessReplacing(destinationBucket, destinationKey);
        return relay(() -> delegate.copyObject(
                sourceBucket, sourceKey, destinationBucket, destinationKey, storageClass, expectedETag));
    }

    /**
     * Copies a version, or the current object when {@code sourceVersionId} is null. Pinned to what
     * it replaces, it is a replace; otherwise a caller who may only create needs a free name.
     */
    @Override
    public CopiedObject copyObject(
            String sourceBucket,
            String sourceKey,
            String sourceVersionId,
            String destinationBucket,
            String destinationKey,
            String storageClass,
            String expectedSourceETag,
            String expectedDestinationETag) {
        requireSource(sourceBucket, sourceKey, sourceVersionId);
        if (expectedDestinationETag != null) {
            require(destinationBucket, destinationKey, FileOperation.REPLACE);
        } else {
            require(destinationBucket, destinationKey, FileOperation.WRITE);
            requireNameFreeUnlessReplacing(destinationBucket, destinationKey);
        }
        return relay(() -> delegate.copyObject(
                sourceBucket,
                sourceKey,
                sourceVersionId,
                destinationBucket,
                destinationKey,
                storageClass,
                expectedSourceETag,
                expectedDestinationETag));
    }

    /**
     * Answered only from scopes that list and show history ({@link Grant#historyListing}). Each
     * entry and folder is filtered against the grant, so a deleted folder never shows where the
     * caller holds no history; the provider's two markers pass through untouched, as {@link
     * #listMultipartUploads} does, so a page the filter empties still leads on. Above every such
     * scope the page is the folders leading down to one, as {@link #listPage}'s is; beside them
     * the call is refused rather than filtered page after page to nothing.
     */
    @Override
    public ObjectVersionPage listVersionsPage(
            String bucket, String prefix, String delimiter, int maxKeys, String keyMarker, String versionIdMarker) {
        requireHistoryHeld();
        requireHeld(FileOperation.LIST);
        String requested = prefix == null ? "" : prefix;
        Grant withHistory = grant.historyListing();
        Optional<String> scoped = withHistory.listablePrefix(bucket, requested);
        if (scoped.isEmpty()) {
            List<String> towardScopes =
                    "/".equals(delimiter) ? withHistory.pathsTowardScopes(bucket, requested) : List.of();
            if (towardScopes.isEmpty()) {
                throw denied();
            }
            return new ObjectVersionPage(List.of(), towardScopes, null, null);
        }
        String listable = scoped.get();
        ObjectVersionPage page = relay(
                () -> delegate.listVersionsPage(bucket, listable, delimiter, maxKeys, keyMarker, versionIdMarker));
        return new ObjectVersionPage(
                page.versions().stream()
                        .filter(entry -> operationsAt(bucket, entry.key()).containsAll(LISTS_HISTORY))
                        .toList(),
                page.commonPrefixes().stream()
                        .filter(folder ->
                                withHistory.listablePrefix(bucket, folder).isPresent())
                        .toList(),
                page.nextKeyMarker(),
                page.nextVersionIdMarker());
    }

    /**
     * Asked of the delegate as one file's history, which not every storage answers as a listing by prefix.
     * Refused and filtered as {@link #listVersionsPage} is.
     */
    @Override
    public ObjectVersionPage listKeyVersionsPage(
            String bucket, String key, int maxKeys, String keyMarker, String versionIdMarker) {
        requireHistoryHeld();
        requireHeld(FileOperation.LIST);
        if (grant.historyListing().listablePrefix(bucket, key).isEmpty()) {
            throw denied();
        }
        if (!operationsAt(bucket, key).containsAll(LISTS_HISTORY)) {
            return new ObjectVersionPage(List.of(), List.of(), null, null);
        }
        return relay(() -> delegate.listKeyVersionsPage(bucket, key, maxKeys, keyMarker, versionIdMarker));
    }

    @Override
    public String presignGetVersion(
            String bucket,
            String key,
            String versionId,
            int expirationMinutes,
            String contentDisposition,
            String contentType) {
        requireHistoryToOpen(bucket, key);
        return relay(() -> delegate.presignGetVersion(
                bucket, key, versionId, cap(expirationMinutes), contentDisposition, contentType));
    }

    @Override
    public StoredObjectContent getObjectVersion(String bucket, String key, String versionId) {
        requireHistoryToOpen(bucket, key);
        return relay(() -> delegate.getObjectVersion(bucket, key, versionId));
    }

    @Override
    public ObjectMeta getObjectVersionMetadata(String bucket, String key, String versionId) {
        requireHistoryToOpen(bucket, key);
        return relay(() -> delegate.getObjectVersionMetadata(bucket, key, versionId));
    }

    /**
     * The permission half of a purge; the newest-entry half is the delegate's, which is handed what
     * this caller holds at the key.
     */
    @Override
    public void deleteObjectVersion(String bucket, String key, String versionId, Set<FileOperation> held) {
        requireMayPurge(bucket, key);
        Set<FileOperation> here = operationsAt(bucket, key);
        here.retainAll(held);
        try {
            relayAction(() -> delegate.deleteObjectVersion(bucket, key, versionId, here));
        } catch (FileOperationDeniedException e) {
            throw new FileOperationDeniedException(scoping, e.operation());
        }
    }

    /** Undoing a deletion writes the file back, so it needs WRITE and REPLACE; a {@code "null"} marker also DELETE. */
    @Override
    public void removeDeleteMarker(String bucket, String key, String markerVersionId) {
        requireMayRemoveDeleteMarker(bucket, key, markerVersionId);
        relayAction(() -> delegate.removeDeleteMarker(bucket, key, markerVersionId));
    }

    @Override
    public void requireMayPurge(String bucket, String key) {
        requireHistoryHeld();
        requireHeld(FileOperation.PURGE);
        if (!operationsAt(bucket, key).containsAll(EnumSet.of(FileOperation.HISTORY, FileOperation.PURGE))) {
            throw denied();
        }
        relayAction(() -> delegate.requireMayPurge(bucket, key));
    }

    @Override
    public void requireMayRemoveDeleteMarker(String bucket, String key, String markerVersionId) {
        requireHistoryHeld();
        require(bucket, key, FileOperation.HISTORY);
        require(bucket, key, FileOperation.WRITE);
        require(bucket, key, FileOperation.REPLACE);
        if (NewestEntryGuard.NULL_VERSION_ID.equals(markerVersionId)) {
            require(bucket, key, FileOperation.DELETE);
        }
        relayAction(() -> delegate.requireMayRemoveDeleteMarker(bucket, key, markerVersionId));
    }

    /** Open to a recipient on any bucket their grant reaches; writing stays bucket administration. */
    @Override
    public List<CorsRule> getCorsRules(String bucket) {
        if (!grant.coversBucket(bucket)) {
            throw denied();
        }
        return relay(() -> delegate.getCorsRules(bucket));
    }

    /** An owner must still reach CORS on their scoped bucket, or the browser cannot upload to it. */
    @Override
    public void putCorsRules(String bucket, List<CorsRule> rules) {
        requireBucketAdmin(bucket);
        relayAction(() -> delegate.putCorsRules(bucket, rules));
    }

    @Override
    public BucketVersioning getBucketVersioning(String bucket) {
        if (!grant.coversBucket(bucket)) {
            throw denied();
        }
        return relay(() -> delegate.getBucketVersioning(bucket));
    }

    /** Versioning applies to the whole bucket, so only an owner whose scope is the whole bucket may set it. */
    @Override
    public void setBucketVersioning(String bucket, boolean enabled) {
        requireWholeBucketAdmin(bucket);
        relayAction(() -> delegate.setBucketVersioning(bucket, enabled));
    }

    @Override
    public void expireNoncurrentVersions(String bucket, String ruleId, Integer days) {
        requireWholeBucketAdmin(bucket);
        relayAction(() -> delegate.expireNoncurrentVersions(bucket, ruleId, days));
    }

    @Override
    public NoncurrentVersionExpiry readNoncurrentVersionExpiry(String bucket) {
        requireBucketAdmin(bucket);
        return relay(() -> delegate.readNoncurrentVersionExpiry(bucket));
    }

    @Override
    public boolean isMfaDeleteOn(String bucket) {
        requireBucketAdmin(bucket);
        return relay(() -> delegate.isMfaDeleteOn(bucket));
    }

    @Override
    public boolean isObjectLockOn(String bucket) {
        requireBucketAdmin(bucket);
        return relay(() -> delegate.isObjectLockOn(bucket));
    }

    /**
     * The lower of this grant's answer and the delegate's, so a share on a connection that is
     * itself scoped reports what the inner narrowing will actually allow. Reporting only the share
     * would badge a row FULL and then refuse the write against it.
     */
    @Override
    public SharePermission permissionAt(String bucket, String key) {
        SharePermission mine = grant.effectivePermission(bucket, key);
        SharePermission underneath = delegate.permissionAt(bucket, key);
        return SharePermission.lower(mine, underneath);
    }

    /**
     * The lower of the grant's history at the key and the delegate's, held only as far as the
     * caller holds the operations: a key without history sees none, a visitor never does.
     */
    @Override
    public HistoryAccess historyAt(String bucket, String key) {
        if (caller == Caller.PUBLIC_LINK_VISITOR || !operations.contains(FileOperation.HISTORY)) {
            return HistoryAccess.NONE;
        }
        HistoryAccess here = HistoryAccess.lower(grant.historyAt(bucket, key), delegate.historyAt(bucket, key));
        return heldOf(here);
    }

    /**
     * The lower of the two layers' highest in {@code bucket}: a ceiling, since the two may reach
     * different folders. Capped by what the caller holds, as {@link #historyAt} is.
     */
    @Override
    public HistoryAccess highestHistoryIn(String bucket) {
        if (caller == Caller.PUBLIC_LINK_VISITOR || !operations.contains(FileOperation.HISTORY)) {
            return HistoryAccess.NONE;
        }
        return heldOf(HistoryAccess.lower(grant.highestHistoryIn(bucket), delegate.highestHistoryIn(bucket)));
    }

    private HistoryAccess heldOf(HistoryAccess allowed) {
        return operations.contains(FileOperation.PURGE) ? allowed : HistoryAccess.lower(allowed, HistoryAccess.SEE);
    }

    /** The provider's, unchanged: a scope narrows what may be reached, not what the provider honours. */
    @Override
    public ProviderCapabilities capabilities() {
        return delegate.capabilities();
    }

    /**
     * Refuses unless {@code operation} is allowed at {@code bucket}/{@code key}. The caller's own
     * permissions are asked first, so a token that may never do it is told that, not that the key
     * lies outside its share.
     */
    private void require(String bucket, String key, FileOperation operation) {
        requireHeld(operation);
        if (!allowsAt(bucket, key, operation)) {
            throw denied();
        }
    }

    /** A copy's source: OPEN, and the history too when the copy reads an old version. */
    private void requireSource(String bucket, String key, String versionId) {
        if (versionId == null) {
            require(bucket, key, FileOperation.OPEN);
        } else {
            requireHistoryToOpen(bucket, key);
        }
    }

    /** History and OPEN at the key, both of which the grant there must allow. */
    private void requireHistoryToOpen(String bucket, String key) {
        requireHistoryHeld();
        require(bucket, key, FileOperation.OPEN);
        require(bucket, key, FileOperation.HISTORY);
    }

    /** A visitor is refused before the key is looked at, whatever its grant says; anyone else must hold history. */
    private void requireHistoryHeld() {
        if (caller == Caller.PUBLIC_LINK_VISITOR) {
            throw denied();
        }
        requireHeld(FileOperation.HISTORY);
    }

    private void requireHeld(FileOperation operation) {
        if (!operations.contains(operation)) {
            throw new FileOperationDeniedException(scoping, operation);
        }
    }

    /** What a version listing needs at each entry it shows. */
    private static final Set<FileOperation> LISTS_HISTORY = EnumSet.of(FileOperation.LIST, FileOperation.HISTORY);

    private boolean allowsAt(String bucket, String key, FileOperation operation) {
        return operations.contains(operation) && grant.operationsAt(bucket, key).contains(operation);
    }

    /** What the caller may do at the key: what it holds, as far as the grant there allows. */
    private Set<FileOperation> operationsAt(String bucket, String key) {
        Set<FileOperation> here = grant.operationsAt(bucket, key);
        here.retainAll(operations);
        return here;
    }

    /** Whether the object at the key is the one {@code parts} assemble into; an unknown ETag is not. */
    private boolean isStillOpen(String bucket, String key, String uploadId) {
        try {
            relay(() -> delegate.listParts(bucket, key, uploadId));
            return true;
        } catch (StorageException e) {
            if (e.isNoSuchUpload()) {
                return false;
            }
            throw e;
        }
    }

    /** Says only whether the caller's own upload made the object, so it needs what completing does. */
    @Override
    public boolean isResultOf(String bucket, String key, String uploadId, List<MultipartPart> parts) {
        require(bucket, key, FileOperation.WRITE);
        return relay(() -> delegate.isResultOf(bucket, key, uploadId, parts));
    }

    /**
     * A caller who may not replace may only create, so a write onto a taken name is refused here,
     * on every path into the key, rather than trusted to each tool's own check. Leaves the race the
     * tools' check always had: something else may take the name between this and the write.
     */
    private void requireNameFreeUnlessReplacing(String bucket, String key) {
        if (nameTakenFor(bucket, key)) {
            throw new NameTakenException();
        }
    }

    /** True when the caller may only create here and a file already has the name. */
    private boolean nameTakenFor(String bucket, String key) {
        return !allowsAt(bucket, key, FileOperation.REPLACE)
                && Boolean.TRUE.equals(relay(() -> delegate.doesObjectExist(bucket, key)));
    }

    /**
     * Whole-bucket administration — writing CORS rules and bucket existence. Denied outright for a share,
     * whoever it names, and for a public link's visitor, who reads only. Permitted to an owner on a
     * bucket their scope names, or on any bucket when nothing narrows them by place (an owner's key
     * with no scope); an absent grant refuses rather than waves through.
     */
    private void requireBucketAdmin(String bucket) {
        boolean permitted = reachesEveryBucket()
                || (caller == Caller.OWNER
                        && operations.containsAll(FileOperation.onCurrentFile())
                        && grant.grantedBuckets()
                                .filter(granted -> granted.contains(bucket))
                                .isPresent());
        if (!permitted) {
            throw denied();
        }
    }

    /**
     * The owner with nothing narrowing them: an unrestricted grant names no bucket and reaches them
     * all. An owner's key counts only when it holds every file permission, as it must on a bucket its
     * scope names too, so a List-only key cannot change a bucket.
     */
    private boolean reachesEveryBucket() {
        return caller == Caller.OWNER
                && grant.isUnrestricted()
                && operations.containsAll(FileOperation.onCurrentFile());
    }

    /** {@link #requireBucketAdmin}, and the scope names the whole bucket, not a folder in it. */
    private void requireWholeBucketAdmin(String bucket) {
        requireBucketAdmin(bucket);
        boolean wholeBucket = grant.isUnrestricted()
                || grant.scopes().stream()
                        .anyMatch(scope -> scope.bucket().equals(bucket)
                                && scope.keyPrefix().isEmpty());
        if (!wholeBucket) {
            throw denied();
        }
    }

    /** Whether provider refusals reach this gateway's caller with the owner's account masked. */
    public boolean masksOwnerAccount() {
        return caller != Caller.OWNER;
    }

    @Override
    public int effectivePresignMinutes(int requestedMinutes) {
        return cap(relay(() -> delegate.effectivePresignMinutes(requestedMinutes)));
    }

    private int cap(int expirationMinutes) {
        return scoping == Scoping.SHARE ? Math.min(expirationMinutes, MAX_PRESIGN_MINUTES) : expirationMinutes;
    }

    /**
     * Runs one call on the owner's storage. A recipient or a visitor acts with the owner's
     * credentials, so a provider refusal can name the owner's account and IAM principal; they get
     * it with those masked. The owner of a scoped connection sees it whole.
     */
    private <T> T relay(Supplier<T> call) {
        return masksOwnerAccount() ? StorageException.maskingOwnerAccount(call) : call.get();
    }

    private void relayAction(Runnable call) {
        relay(() -> {
            call.run();
            return null;
        });
    }

    private ScopeDeniedException denied() {
        return scoping == Scoping.SHARE ? ScopeDeniedException.share() : ScopeDeniedException.outOfScope();
    }
}
