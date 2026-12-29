package com.streamvessel.be.service.storage;

import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import java.io.InputStream;
import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * SDK-agnostic gateway to one storage connection's S3-compatible backend. Every method
 * takes the bucket explicitly; an implementation holds the underlying client (and, under
 * v2, the presigner). Only domain types cross this boundary — no SDK type leaks past it.
 *
 * <p>{@link V2StorageGateway} is the AWS SDK v2 ({@code S3Client}/{@code S3Presigner})
 * implementation.
 *
 * <p><strong>Every</strong> method here reports a backend failure as {@link StorageException}. The
 * one gap: {@link #getObject} and {@link #getObjectRange} hand back a live stream, so only request
 * initiation is covered — a failure while draining it surfaces as the implementation's own type.
 *
 * User-metadata values cross this seam exactly as the user typed them, in both directions. Making
 * a value that a header cannot carry survive the wire is an implementation's own business. A
 * Content-Disposition crosses as typed on the way in and exactly as stored on the way out; only the
 * write side reshapes what a header cannot represent.
 */
public interface StorageGateway {

    /**
     * S3's ceiling on one {@code DeleteObjects} request, which {@link #bulkDelete} (and so
     * {@link #deleteObjects}) sends unsplit, so a longer list is the caller's to break up.
     */
    int MAX_DELETE_KEYS = 1000;

    /**
     * A single page under {@code prefix}, bounded by {@code maxKeys}. Pass the previous page's
     * {@link ObjectPage#nextContinuationToken()} to advance; {@code null} starts at the beginning.
     */
    ObjectPage listPage(String bucket, String prefix, String delimiter, int maxKeys, String continuationToken);

    /** Objects at any depth under {@code prefix} whose keys sort after {@code startAfter}; null starts at the beginning. */
    ObjectPage listPageAfter(String bucket, String prefix, int maxKeys, String startAfter);

    /**
     * First-page object keys under {@code prefix} (preserves the existing non-paginated
     * delete-by-prefix listing behaviour).
     */
    List<String> listKeys(String bucket, String prefix);

    /**
     * Presigned GET URL. A non-null {@code contentDisposition} or {@code contentType} overrides that
     * response header for this link only; the stored object keeps its own.
     */
    String presignGet(String bucket, String key, int expirationMinutes, String contentDisposition, String contentType);

    /** Presigned PUT (upload) URL. */
    String presignPut(String bucket, String key, int expirationMinutes);

    /**
     * Presigned PUT that, with {@code ifNoneMatch}, the provider accepts only while nothing exists at
     * the key ({@code If-None-Match: *} is signed in). Answers the headers actually signed, which the
     * uploader must send unchanged.
     */
    default PresignedPut presignPut(String bucket, String key, int expirationMinutes, boolean ifNoneMatch) {
        return presignPut(bucket, key, expirationMinutes, ifNoneMatch, ObjectAttributes.NONE);
    }

    /**
     * Presigned PUT that stores {@code attributes} on the object: each header they set is signed in
     * and comes back in the answer, which the uploader must send unchanged. {@code attributes} is
     * never null; its {@code storageClass} is ignored.
     */
    PresignedPut presignPut(
            String bucket, String key, int expirationMinutes, boolean ifNoneMatch, ObjectAttributes attributes);

    /**
     * Opens a multipart upload and returns its {@code uploadId}. Bytes are uploaded separately,
     * part by part; the object appears in the bucket only on {@link #completeMultipartUpload}.
     *
     * <p>{@code attributes} is never null.
     */
    String createMultipartUpload(String bucket, String key, ObjectAttributes attributes);

    /**
     * Presigned {@code UploadPart} URL for one part of an open multipart upload — the only
     * multipart step a browser performs directly against the storage provider, since it is the only one
     * carrying the file's bytes.
     */
    String presignUploadPart(String bucket, String key, String uploadId, int partNumber, int expirationMinutes);

    /** A part URL for a caller who may add files but not replace one. S3's can write nothing else. */
    default String presignPartOfNewFile(
            String bucket, String key, String uploadId, int partNumber, int expirationMinutes) {
        return presignUploadPart(bucket, key, uploadId, partNumber, expirationMinutes);
    }

    /** The part's ETag where the storage answers the PUT with none; null where it answers one. */
    default String partETag(String bucket, String key, String uploadId, int partNumber) {
        return null;
    }

    /**
     * Uploads one part's bytes from this process, for a caller with no browser to presign for.
     *
     * @return the part's ETag, for {@link #completeMultipartUpload}.
     */
    String uploadPart(String bucket, String key, String uploadId, int partNumber, byte[] content);

    /**
     * One part copied straight from a source object's byte range, server-side. {@code firstByte} and
     * {@code lastByte} are inclusive, as HTTP ranges are. The source must be reachable by the same
     * credentials as the destination.
     *
     * @return the part's ETag, for {@link #completeMultipartUpload}.
     */
    default String uploadPartCopy(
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

    /**
     * {@link #uploadPartCopy}, refusing the copy outright unless the source object's current ETag
     * still matches {@code expectedETag} — the provider's own precondition check ({@code
     * x-amz-copy-source-if-match}). A multipart copy reads its source once per part, on its own
     * schedule; without a condition shared by every part, a source overwritten mid-transfer hands
     * back parts from two different revisions that still assemble into one object with no error at
     * all. Pass the source's ETag as read before the first part, the same value for every part of
     * one transfer, never a value re-read per part — re-reading would only move the race, not close
     * it.
     *
     * @return the part's ETag, for {@link #completeMultipartUpload}.
     */
    String uploadPartCopy(
            String bucket,
            String key,
            String uploadId,
            int partNumber,
            String sourceBucket,
            String sourceKey,
            long firstByte,
            long lastByte,
            String expectedETag);

    /**
     * Assembles the uploaded parts into the final object. {@code parts} must be ascending by number.
     *
     * @return the version and ETag the completion made, without a last-modified time, which the
     *     provider does not send
     */
    default CopiedObject completeMultipartUpload(
            String bucket, String key, String uploadId, List<MultipartPart> parts) {
        return completeMultipartUpload(bucket, key, uploadId, parts, null);
    }

    /**
     * {@link #completeMultipartUpload(String, String, String, List)}, refused (412) unless the object
     * at the key is still the revision {@code ifMatch} names; null completes unconditionally. Holds
     * only where the provider honours {@code If-Match} on a completion.
     */
    CopiedObject completeMultipartUpload(
            String bucket, String key, String uploadId, List<MultipartPart> parts, String ifMatch);

    /** Whether the object at the key is what this upload, completed from {@code parts}, made. */
    default boolean isResultOf(String bucket, String key, String uploadId, List<MultipartPart> parts) {
        return MultipartETag.matches(getObjectMetadata(bucket, key).eTag(), parts);
    }

    /** Discards an open multipart upload and its parts, which are billed until removed. */
    void abortMultipartUpload(String bucket, String key, String uploadId);

    /**
     * One page of uploads opened under {@code prefix} and neither completed nor aborted, in the
     * order the provider returns them, which for S3 is by key and never by date. The two markers
     * are the ones the previous page handed back in {@link MultipartUploadPage#nextKeyMarker()}
     * and {@link MultipartUploadPage#nextUploadIdMarker()}; both null asks for the first page.
     */
    MultipartUploadPage listMultipartUploads(
            String bucket, String prefix, int maxUploads, String keyMarker, String uploadIdMarker);

    /** The first page: the five-argument form with no markers. */
    default MultipartUploadPage listMultipartUploads(String bucket, String prefix, int maxUploads) {
        return listMultipartUploads(bucket, prefix, maxUploads, null, null);
    }

    /**
     * Every part already landed for one open multipart upload, in ascending part-number order — the
     * order S3 itself returns them in, never re-sorted. Paginates internally, unlike {@link
     * #listMultipartUploads}: a caller resuming an interrupted upload needs the whole manifest, and
     * one upload is capped at {@link MultipartRules#MAX_PART_NUMBER} parts regardless, so unlike
     * object enumeration this is always safely bounded.
     *
     * @throws StorageException with {@link StorageException#isNoSuchUpload()} true when the upload
     *     is not open any more — completed, aborted, or reaped.
     */
    List<UploadedPart> listParts(String bucket, String key, String uploadId);

    boolean doesObjectExist(String bucket, String key);

    default StoredObjectContent getObject(String bucket, String key) {
        return getObject(bucket, key, null);
    }

    /**
     * {@link #getObject}, refusing the read outright unless the object's current ETag still matches
     * {@code expectedETag} (HTTP {@code If-Match}) — the same pin {@link #getObjectRange(String,
     * String, long, long, String)} offers a ranged read, for a caller reading the whole object in
     * one call instead. Without it, a whole-object copy that carries the source's metadata
     * separately from its bytes (a HEAD, then a GET) can read the metadata of one revision and the
     * bytes of another if a replacement lands in between — a hybrid object no single request failed
     * on.
     */
    StoredObjectContent getObject(String bucket, String key, String expectedETag);

    /** Bytes {@code start}..{@code end} inclusive (HTTP range semantics), without a whole read. */
    default StoredObjectContent getObjectRange(String bucket, String key, long start, long end) {
        return getObjectRange(bucket, key, start, end, null);
    }

    /**
     * {@link #getObjectRange}, refusing the read outright unless the object's current ETag still
     * matches {@code expectedETag} (HTTP {@code If-Match}) — see {@link #uploadPartCopy(String,
     * String, String, int, String, String, long, long, String)} for why a multipart copy needs this
     * pinned to one value shared across every part rather than re-read per part.
     */
    StoredObjectContent getObjectRange(String bucket, String key, long start, long end, String expectedETag);

    /**
     * Writes an object carrying {@code attributes} in full, including its user metadata, as a
     * single PUT or, past one part's size, a multipart upload. The caller keeps ownership of
     * {@code content} and closes it.
     */
    default void putObject(
            String bucket, String key, InputStream content, ObjectAttributes attributes, long contentLength) {
        putObject(bucket, key, content, attributes, contentLength, null);
    }

    /**
     * {@link #putObject(String, String, InputStream, ObjectAttributes, long)}, written only if the
     * object is still the revision {@code ifMatch} names (HTTP {@code If-Match}); null writes
     * unconditionally. A stale ETag is refused by the provider with a 412, which
     * {@link StorageException#isPreconditionFailed()} reads, and the object is left as it was. The
     * condition rides on the single PUT or on the multipart completion, so a large write is held to
     * it too. A provider that ignores the header writes anyway.
     *
     * @return the ETag the provider answered for the object written, exactly as sent (quotes
     *         included), or null when it sent none
     */
    String putObject(
            String bucket,
            String key,
            InputStream content,
            ObjectAttributes attributes,
            long contentLength,
            String ifMatch);

    void deleteObject(String bucket, String key);

    /**
     * Batch delete; a no-op when {@code keys} is empty. At most {@link #MAX_DELETE_KEYS} keys — the
     * request is sent unsplit, and a longer one is refused by the provider.
     *
     * @return one entry per key the backend refused, empty when it took all of them. A bulk delete
     *         that removed nothing still answers 200, so ignoring this is reporting a guess.
     */
    default List<DeleteFailure> deleteObjects(String bucket, List<String> keys) {
        return bulkDelete(bucket, keys).refused();
    }

    /**
     * {@link #deleteObjects} that also answers the keys the backend says it removed. A backend may
     * leave that list out even when it removed every key.
     */
    BulkDeleteResponse bulkDelete(String bucket, List<String> keys);

    /**
     * Removes one listing page of the empty folders under {@code prefix}, its own included. A no-op on S3.
     *
     * @return what to pass as {@code resume} next, or null once all are done
     */
    default String deleteEmptyFolders(String bucket, String prefix, String resume) {
        return null;
    }

    /**
     * Removes those of {@code folders}, each ending in {@code /}, that a move has emptied. The provider
     * refuses one that still holds anything. A no-op where a folder is only a prefix.
     *
     * @return the folders still there
     */
    default List<String> deleteEmptiedFolders(String bucket, List<String> folders) {
        return List.of();
    }

    /** Drives the connection-test error mapping, which branches on the translated exception. */
    List<BucketInfo> listBuckets();

    /**
     * Does this bucket exist and answer to these credentials? The first half of a scoped
     * connection's test, where {@code listBuckets} is exactly the call the credentials are not
     * allowed to make. Throws rather than returning false, so the caller can tell "no such bucket"
     * from "denied" — the whole point of asking separately from the prefix probe that follows.
     */
    void headBucket(String bucket);

    /**
     * Creates {@code bucket} on this connection's account. A null {@code locationConstraint} sends
     * no {@code CreateBucketConfiguration}, which a custom endpoint and AWS us-east-1 both expect;
     * AWS refuses a constraint naming us-east-1 outright.
     */
    void createBucket(String bucket, String locationConstraint);

    ObjectMeta getObjectMetadata(String bucket, String key);

    /**
     * The storage class a listing reports for exactly {@code key}, or {@code null} when the listing
     * names none or does not hold the key. A HEAD leaves the class out for the default one on AWS
     * and on several S3-compatible providers, while their listings name it on every entry.
     */
    String listedStorageClass(String bucket, String key);

    /**
     * Replace an object's metadata in place via a self-copy with the REPLACE directive.
     * {@code userMetadata} is never null; empty clears every entry.
     *
     * <p>{@code storageClass} is carried separately from {@code headers} so that it can only be
     * set from what a HEAD reported, never from caller input: a copy that omits it writes
     * {@code STANDARD}, and one that takes it from an editable map is a transition anyone who can
     * edit metadata could trigger.
     */
    void replaceObjectMetadata(
            String bucket,
            String key,
            Map<String, String> userMetadata,
            Map<String, Object> headers,
            String storageClass);

    /** @return the destination object's last-modified timestamp. */
    default Date copyObject(String sourceBucket, String sourceKey, String destinationBucket, String destinationKey) {
        return copyObject(sourceBucket, sourceKey, destinationBucket, destinationKey, null, null);
    }

    /**
     * {@link #copyObject(String, String, String, String)}, requesting {@code storageClass} on the
     * destination object. {@code null} means no preference, exactly like the bare overload.
     *
     * @return the destination object's last-modified timestamp.
     */
    default Date copyObject(
            String sourceBucket,
            String sourceKey,
            String destinationBucket,
            String destinationKey,
            String storageClass,
            String expectedETag) {
        return copyObject(
                        sourceBucket,
                        sourceKey,
                        null,
                        destinationBucket,
                        destinationKey,
                        storageClass,
                        expectedETag,
                        null)
                .lastModified();
    }

    /**
     * Copies one version of the source, or its current object when {@code sourceVersionId} is null,
     * and requests {@code storageClass} on the destination: a copy that names no class is written
     * as {@code STANDARD}. {@code expectedSourceETag} pins the source ({@code x-amz-copy-source-if-match})
     * and {@code expectedDestinationETag} pins what the copy replaces ({@code If-Match}), which only
     * {@link ProviderCapabilities#honoursIfMatch()} providers hold to; either may be null.
     */
    CopiedObject copyObject(
            String sourceBucket,
            String sourceKey,
            String sourceVersionId,
            String destinationBucket,
            String destinationKey,
            String storageClass,
            String expectedSourceETag,
            String expectedDestinationETag);

    /**
     * {@link #uploadPartCopy(String, String, String, int, String, String, long, long, String)} from
     * one version of the source; null copies its current object.
     */
    String uploadPartCopy(
            String bucket,
            String key,
            String uploadId,
            int partNumber,
            String sourceBucket,
            String sourceKey,
            String sourceVersionId,
            long firstByte,
            long lastByte,
            String expectedETag);

    // --- version history: see docs/design-notes/versioning.md ---------------------------------

    /**
     * One page of the versions and delete markers under {@code prefix}, in timeline order (see
     * {@link ObjectVersionPage#timeline}). Pass the previous page's two next-markers to advance; both
     * null start at the beginning. Never more than one page per call: a file saved every minute can
     * have more versions than anyone could wait for.
     */
    ObjectVersionPage listVersionsPage(
            String bucket, String prefix, String delimiter, int maxKeys, String keyMarker, String versionIdMarker);

    /**
     * One page of exactly {@code key}'s history: {@link #listVersionsPage} by prefix, narrowed to
     * the key, and ended at the first entry of another key.
     */
    default ObjectVersionPage listKeyVersionsPage(
            String bucket, String key, int maxKeys, String keyMarker, String versionIdMarker) {
        return listVersionsPage(bucket, key, null, maxKeys, keyMarker, versionIdMarker)
                .onlyKey(key);
    }

    /** {@link #presignGet} for one version. The version id is signed in, so the link reads only that version. */
    String presignGetVersion(
            String bucket,
            String key,
            String versionId,
            int expirationMinutes,
            String contentDisposition,
            String contentType);

    /** One version's bytes. A delete marker has none, and the provider answers 405. */
    StoredObjectContent getObjectVersion(String bucket, String key, String versionId);

    /** One version's metadata, as {@link #getObjectMetadata} reads the current object's. */
    ObjectMeta getObjectVersionMetadata(String bucket, String key, String versionId);

    /**
     * Permanently deletes one version or delete marker of {@code key}. Reads the key's newest entry
     * first and refuses with {@link FileOperationDeniedException} unless {@code held} covers what the
     * purge does to the file ({@link NewestEntryGuard}). The guard lives in the implementation, so it
     * holds for an owner, who gets the raw gateway.
     */
    void deleteObjectVersion(String bucket, String key, String versionId, Set<FileOperation> held);

    /**
     * Removes one delete marker, which brings the file back when no other marker is above its newest
     * version. Refuses with {@link DeleteMarkerNotLatestException} unless the marker is the key's
     * newest entry, so it can never remove content.
     */
    void removeDeleteMarker(String bucket, String key, String markerVersionId);

    /**
     * Refuses as {@link #removeDeleteMarker} would if the caller may not remove the marker, without
     * removing it, so an undelete of several files checks them all first. Not a default method, for
     * the reason {@link #permissionAt} is not.
     */
    void requireMayRemoveDeleteMarker(String bucket, String key, String markerVersionId);

    /**
     * Refuses unless the caller may delete old versions at {@code key} forever, without deleting
     * any, so a purge that will be refused is never recorded. Not a default method, for the reason
     * {@link #permissionAt} is not.
     */
    void requireMayPurge(String bucket, String key);

    /**
     * Current CORS rules, or {@code null} when the bucket has none configured — the "no CORS"
     * signal is an answer, not a failure, so it never reaches the caller as an exception.
     */
    List<CorsRule> getCorsRules(String bucket);

    void putCorsRules(String bucket, List<CorsRule> rules);

    /** {@code ON}, {@code SUSPENDED} or {@code NEVER_ON}. A provider without versioning throws its 501. */
    BucketVersioning getBucketVersioning(String bucket);

    /** Turns versioning on, or suspends it. Versioning that was ever on cannot be removed. */
    void setBucketVersioning(String bucket, boolean enabled);

    /**
     * Sets the lifecycle rule {@code ruleId} to remove old versions {@code days} after they were
     * replaced, or removes that rule when {@code days} is null. Reads the bucket's lifecycle
     * configuration, changes that one rule and writes it back, because a write replaces the whole
     * configuration: every other rule is kept exactly as read.
     */
    void expireNoncurrentVersions(String bucket, String ruleId, Integer days);

    /** Whether the bucket's lifecycle removes old versions. No configuration reads as never. */
    NoncurrentVersionExpiry readNoncurrentVersionExpiry(String bucket);

    /** Whether deleting a version needs the MFA header, which this app cannot send. */
    boolean isMfaDeleteOn(String bucket);

    /** Whether Object Lock is on, which keeps versioning from being suspended. No configuration is false. */
    boolean isObjectLockOn(String bucket);

    /**
     * The level the caller holds at {@code key}: {@code FULL} on an unrestricted gateway, null
     * where they may see a folder but do nothing in it.
     *
     * <p>Deliberately not a default method — an implementation that forgot to answer would report
     * unrestricted access.
     */
    SharePermission permissionAt(String bucket, String key);

    /**
     * What the caller may do with the history at {@code key}: {@code PURGE} on an unrestricted
     * gateway, {@code NONE} where they see no old versions. Not a default method, for the reason
     * {@link #permissionAt} is not.
     */
    HistoryAccess historyAt(String bucket, String key);

    /**
     * The most the caller may do with history anywhere in {@code bucket}, in at least one folder:
     * {@code PURGE} on an unrestricted gateway. Not a default method, for the same reason.
     */
    HistoryAccess highestHistoryIn(String bucket);

    /**
     * How long a presigned URL from this gateway will actually last, which may be less than asked
     * for. A caller that reports the lifetime to a user must report this, not what it requested.
     */
    default int effectivePresignMinutes(int requestedMinutes) {
        return requestedMinutes;
    }

    /**
     * What the provider behind this gateway honours on a PUT, as {@code S3ClientProvider} decided
     * it when it built the gateway. A default that trusts no condition: a gateway that forgot to
     * answer must not claim protection the provider may not give.
     */
    default ProviderCapabilities capabilities() {
        return ProviderCapabilities.of(ProviderCapabilities.Provider.S3_COMPATIBLE);
    }
}
