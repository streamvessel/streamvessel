package com.streamvessel.be.service.versioning;

import static com.streamvessel.be.service.storage.NewestEntryGuard.NULL_VERSION_ID;

import com.streamvessel.be.activity.ConnectionActivityAction;
import com.streamvessel.be.activity.ConnectionActivityRecorder;
import com.streamvessel.be.activity.ConnectionActor;
import com.streamvessel.be.controller.dto.ObjectVersionPageDto;
import com.streamvessel.be.controller.dto.PresignedLinkDto;
import com.streamvessel.be.controller.dto.RestoredVersionDto;
import com.streamvessel.be.controller.dto.UndeleteRequest;
import com.streamvessel.be.controller.dto.UndeleteResultDto;
import com.streamvessel.be.controller.dto.VersionRestoreRequest;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.WriteConflictException;
import com.streamvessel.be.service.storage.CopiedObject;
import com.streamvessel.be.service.storage.DeleteMarkerNotLatestException;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.NewestVersionArchivedException;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.storage.ObjectVersionPage;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.ServerSideMultipartCopy;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;
import org.springframework.web.server.ResponseStatusException;

/**
 * A file's version history: list it a page at a time, read one version, restore one by copying it
 * on top of the current file, bring a deleted file back, and delete one version forever. Who may do this is the gateway's to decide; see
 * docs/design-notes/versioning.md.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class ObjectVersionService {

    /** S3's ceiling on one {@code ListObjectVersions} page. */
    public static final int MAX_PAGE_SIZE = 1000;

    public static final int DEFAULT_PAGE_SIZE = 100;

    /**
     * Entries of a prefix's history read per undelete call. Each deleted file on the page costs its
     * own removals, and a listing where its history runs on past the page, so the page stays well under S3's ceiling to keep one call short.
     */
    static final int UNDELETE_PAGE_SIZE = 200;

    private static final int UNDELETES_IN_FLIGHT = 8;

    private final S3Service s3Service;
    private final ConnectionActivityRecorder activity;

    /**
     * One page of the history of exactly {@code key}, or of everything under {@code prefix}. Exactly
     * one of the two is given.
     */
    public ObjectVersionPageDto listVersions(
            StorageGateway gw,
            String bucket,
            String key,
            String prefix,
            String delimiter,
            String keyMarker,
            String versionIdMarker,
            int limit) {
        if (isBlank(key) == (prefix == null)) {
            throw badRequest("Give either key or prefix");
        }
        if (limit < 1 || limit > MAX_PAGE_SIZE) {
            throw badRequest("limit must be between 1 and " + MAX_PAGE_SIZE);
        }
        if (isBlank(keyMarker) && !isBlank(versionIdMarker)) {
            throw badRequest("versionIdMarker needs its keyMarker");
        }
        String fromKey = blankToNull(keyMarker);
        String fromVersion = blankToNull(versionIdMarker);
        ObjectVersionPage page = isBlank(key)
                ? gw.listVersionsPage(bucket, prefix, blankToNull(delimiter), limit, fromKey, fromVersion)
                : gw.listKeyVersionsPage(bucket, key, limit, fromKey, fromVersion);
        return ObjectVersionPageDto.of(page, gw, bucket);
    }

    /** A download link for one version, or with {@code inline} one a browser tab may show it in. */
    public PresignedLinkDto versionLink(
            StorageGateway gw, String bucket, String key, String versionId, boolean inline) {
        requireVersion(key, versionId);
        int minutes = s3Service.internalDownloadLinkMinutes(gw);
        String link = s3Service.getVersionLink(gw, bucket, key, versionId, minutes, inline);
        return PresignedLinkDto.lasting(link, minutes, S3Service.INTERNAL_GET_LINK_MINUTES);
    }

    public StoredObjectContent versionContent(StorageGateway gw, String bucket, String key, String versionId) {
        requireVersion(key, versionId);
        return gw.getObjectVersion(bucket, key, versionId);
    }

    public ObjectMeta versionMetadata(StorageGateway gw, String bucket, String key, String versionId) {
        requireVersion(key, versionId);
        return gw.getObjectVersionMetadata(bucket, key, versionId);
    }

    /**
     * Copies {@code versionId} on top of the current file, which keeps every version and so can be
     * undone by restoring the one it replaced. The copy keeps the version's content, content type,
     * user metadata and storage class.
     *
     * The caller's pins are checked against a HEAD of the current file just before the copy: the
     * version id always, the ETag where the provider does not honour {@code If-Match}. Where it does,
     * the ETag also rides on the copy itself, so only the version-id half has a gap between the two.
     */
    public RestoredVersionDto restore(
            StorageGateway gw, ConnectionActor actor, String bucket, VersionRestoreRequest request) {
        String key = request.key();
        String versionId = request.versionId();
        requireVersion(key, versionId);
        String expectedVersionId = blankToNull(request.expectedCurrentVersionId());
        String expectedETag = blankToNull(request.expectedCurrentETag());

        ObjectMeta version = gw.getObjectVersionMetadata(bucket, key, versionId);
        ObjectMeta current = currentOrNull(gw, bucket, key);
        requireStillCurrent(gw, bucket, key, current, expectedVersionId, expectedETag);

        String replaced = current == null ? null : versionIdOf(current);
        Long size = version.contentLength();
        CopiedObject made;
        try {
            made = size != null && size > ServerSideMultipartCopy.SINGLE_COPY_MAX_BYTES
                    ? copyInParts(gw, bucket, key, versionId, version, expectedETag)
                    // The version itself cannot change, so its ETag needs no pin; only what it replaces does.
                    : gw.copyObject(bucket, key, versionId, bucket, key, version.storageClass(), null, expectedETag);
        } catch (StorageException e) {
            if (expectedETag != null && e.getKind() == StorageException.Kind.SERVICE && e.isWriteConflict()) {
                throw new WriteConflictException(e);
            }
            throw e;
        }
        activity.recordDone(actor, ConnectionActivityAction.RESTORE, bucket, key, versionId, version.lastModified());
        return new RestoredVersionDto(
                key, made.versionId(), made.eTag(), size, made.lastModified(), versionId, undoTo(gw, replaced, made));
    }

    /**
     * Brings deleted files back by removing every delete marker above each one's newest version:
     * each plain delete of a deleted file adds another, and removing only the top one leaves it
     * deleted. A file with no version left under its markers, and a file written again since, are
     * left as they are. With a prefix, one page of its history per call. Every key's markers are read
     * before any is removed, so a blank key or one the scope refuses changes nothing.
     */
    public UndeleteResultDto undelete(
            StorageGateway gw, ConnectionActor actor, String bucket, UndeleteRequest request) {
        boolean byKeys = request.keys() != null && !request.keys().isEmpty();
        if (byKeys == (request.prefix() != null)) {
            throw badRequest("Give either keys or prefix");
        }
        if (byKeys) {
            if (request.keys().stream().anyMatch(key -> isBlank(key))) {
                throw badRequest("A key is required");
            }
            Map<String, MarkersAbove> read = new LinkedHashMap<>();
            for (String key : request.keys()) {
                read.put(key, markersAbove(gw, bucket, key));
            }
            return undeleteAll(gw, actor, bucket, read).answer(null);
        }
        ObjectVersionPage page = gw.listVersionsPage(
                bucket, request.prefix(), null, UNDELETE_PAGE_SIZE, blankToNull(request.keyMarker()), null);
        // A key whose newest entry fell on an earlier page was handled there, whole.
        Map<String, MarkersAbove> read = new LinkedHashMap<>();
        for (int i = 0; i < page.versions().size(); i++) {
            ObjectVersion entry = page.versions().get(i);
            if (entry.latest() && entry.deleteMarker()) {
                List<String> markers = markersOnPage(page.versions(), i);
                read.put(
                        entry.key(),
                        markers == null ? markersAbove(gw, bucket, entry.key()) : new MarkersAbove(null, markers));
            }
        }
        return undeleteAll(gw, actor, bucket, read).answer(nextKeyAfter(page));
    }

    /** The markers from {@code first} to the version they hide, or null where the page does not reach that version. */
    private static List<String> markersOnPage(List<ObjectVersion> page, int first) {
        List<String> markers = new ArrayList<>();
        for (ObjectVersion entry : page.subList(first, page.size())) {
            if (!entry.key().equals(page.get(first).key())) {
                return null;
            }
            if (!entry.deleteMarker()) {
                return markers;
            }
            markers.add(entry.versionId());
        }
        return null;
    }

    private Undeleted undeleteAll(
            StorageGateway gw, ConnectionActor actor, String bucket, Map<String, MarkersAbove> read) {
        // A scope may let the caller read a key's history but not write the file back.
        read.forEach((key, above) ->
                above.markers().forEach(marker -> gw.requireMayRemoveDeleteMarker(bucket, key, marker)));
        List<String> keys = List.copyOf(read.keySet());
        UndeleteOutcome[] done = new UndeleteOutcome[keys.size()];
        AtomicInteger next = new AtomicInteger();
        AtomicReference<RuntimeException> failure = new AtomicReference<>();
        // Side by side: on Azure each file is a copy to wait for. Closing the executor publishes every write.
        try (ExecutorService workers = Executors.newVirtualThreadPerTaskExecutor()) {
            for (int i = 0; i < Math.min(UNDELETES_IN_FLIGHT, done.length); i++) {
                workers.submit(() -> {
                    int at;
                    while (failure.get() == null && (at = next.getAndIncrement()) < done.length) {
                        String key = keys.get(at);
                        MarkersAbove above = read.get(key);
                        try {
                            done[at] = above.settled() != null
                                    ? above.settled()
                                    : removeMarkers(gw, bucket, key, above.markers());
                        } catch (RuntimeException e) {
                            failure.compareAndSet(null, e);
                        }
                    }
                });
            }
        }
        Undeleted outcome = new Undeleted();
        for (int i = 0; i < done.length; i++) {
            if (done[i] == UndeleteOutcome.RESTORED) {
                activity.recordDone(actor, ConnectionActivityAction.UNDELETE, bucket, keys.get(i), null, null);
            }
            if (done[i] != null) {
                outcome.add(keys.get(i), done[i]);
            }
        }
        if (failure.get() != null) {
            throw failure.get();
        }
        return outcome;
    }

    /** A key's delete markers above its newest version, newest first; or why there is nothing to remove. */
    private record MarkersAbove(UndeleteOutcome settled, List<String> markers) {}

    /**
     * The next call starts after the last key of this page. Every key on it was handled whole, and
     * a version marker could name a delete marker this call removed. Without a version marker the
     * storage says itself where the next file starts.
     */
    private static String nextKeyAfter(ObjectVersionPage page) {
        if (page.nextKeyMarker() == null) {
            return null;
        }
        return page.versions().isEmpty() || page.nextVersionIdMarker() == null
                ? page.nextKeyMarker()
                : page.versions().getLast().key();
    }

    private static MarkersAbove markersAbove(StorageGateway gw, String bucket, String key) {
        List<String> markers = new ArrayList<>();
        String keyMarker = null;
        String versionIdMarker = null;
        do {
            ObjectVersionPage page = gw.listKeyVersionsPage(bucket, key, MAX_PAGE_SIZE, keyMarker, versionIdMarker);
            for (ObjectVersion entry : page.versions()) {
                if (!entry.deleteMarker()) {
                    return markers.isEmpty()
                            ? new MarkersAbove(UndeleteOutcome.NOT_DELETED, List.of())
                            : new MarkersAbove(null, markers);
                }
                markers.add(entry.versionId());
            }
            keyMarker = page.nextKeyMarker();
            versionIdMarker = page.nextVersionIdMarker();
        } while (keyMarker != null);
        // Azure keeps no marker, so there a file with no version left has no history at all.
        return new MarkersAbove(UndeleteOutcome.NOTHING_TO_RESTORE, List.of());
    }

    /**
     * Removes the markers newest first, so each one is the latest entry when it goes. Once one has
     * gone the file is back: a later marker that is no longer the latest (a version written in the
     * same second sorts below it) stays where it is.
     */
    private static UndeleteOutcome removeMarkers(StorageGateway gw, String bucket, String key, List<String> markers) {
        boolean removedOne = false;
        for (String marker : markers) {
            try {
                gw.removeDeleteMarker(bucket, key, marker);
                removedOne = true;
            } catch (DeleteMarkerNotLatestException notLatest) {
                if (removedOne) {
                    return UndeleteOutcome.RESTORED;
                }
                // Written again, or its last version went in between.
                UndeleteOutcome now = markersAbove(gw, bucket, key).settled();
                return now == null ? UndeleteOutcome.NOT_DELETED : now;
            } catch (NewestVersionArchivedException archived) {
                return UndeleteOutcome.ARCHIVED;
            }
        }
        return UndeleteOutcome.RESTORED;
    }

    private enum UndeleteOutcome {
        RESTORED,
        NOTHING_TO_RESTORE,
        NOT_DELETED,
        ARCHIVED
    }

    private static final class Undeleted {
        private final List<String> restored = new ArrayList<>();
        private final List<String> nothingToRestore = new ArrayList<>();
        private final List<String> notDeleted = new ArrayList<>();
        private final List<String> archived = new ArrayList<>();

        void add(String key, UndeleteOutcome outcome) {
            switch (outcome) {
                case RESTORED -> restored.add(key);
                case NOTHING_TO_RESTORE -> nothingToRestore.add(key);
                case NOT_DELETED -> notDeleted.add(key);
                case ARCHIVED -> archived.add(key);
            }
        }

        UndeleteResultDto answer(String nextKeyMarker) {
            return new UndeleteResultDto(restored, nothingToRestore, notDeleted, archived, nextKeyMarker);
        }
    }

    /**
     * Permanently deletes one version or delete marker. What purging the key's newest entry also
     * needs is the gateway's to check, against everything here: who may purge at all is the
     * decorator's (docs/design-notes/versioning.md). Its activity row is written before the purge
     * is sent, and the purge is refused when that fails. The row names the version by when it was
     * written too, read just before, since nothing can read it after.
     */
    public void purge(StorageGateway gw, ConnectionActor actor, String bucket, String key, String versionId) {
        requireVersion(key, versionId);
        // Only a purge the caller may make is recorded.
        gw.requireMayPurge(bucket, key);
        Long row = activity.startPurge(actor, bucket, key, versionId, lastModifiedOrNull(gw, bucket, key, versionId));
        try {
            gw.deleteObjectVersion(bucket, key, versionId, FileOperation.all());
        } catch (RuntimeException e) {
            activity.finishPurge(row, false);
            throw e;
        }
        activity.finishPurge(row, true);
    }

    /**
     * When a version was written, or null where it cannot be read: a delete marker has no metadata,
     * a key that may purge but not open reads none, and a failed read must not stop a purge the
     * caller may make.
     */
    private static Instant lastModifiedOrNull(StorageGateway gw, String bucket, String key, String versionId) {
        try {
            ObjectMeta version = gw.getObjectVersionMetadata(bucket, key, versionId);
            return version == null ? null : version.lastModified();
        } catch (StorageException | ScopeDeniedException e) {
            log.debug(
                    "No date for version {} of {} in {} before its purge: {}", versionId, key, bucket, e.getMessage());
            return null;
        }
    }

    /**
     * The version a restore replaced, or null when the copy itself was written as the "null"
     * version over it (versioning suspended or never on), so nothing is left to undo to. On a bucket
     * versioning again, a "null" current survives the copy and can be restored, unless the storage
     * gave it another id on the way.
     */
    private static String undoTo(StorageGateway gw, String replaced, CopiedObject made) {
        boolean cannotBeAskedFor = NULL_VERSION_ID.equals(replaced)
                && (made.versionId() == null
                        || NULL_VERSION_ID.equals(made.versionId())
                        || gw.capabilities().givesNullVersionsAnId());
        return cannotBeAskedFor ? null : replaced;
    }

    /**
     * The completion sends no date, so it is read from the version the completion made, which no
     * later save changes. That read is best effort: the restore has landed, and failing it now would
     * invite a retry that copies again.
     */
    private static CopiedObject copyInParts(
            StorageGateway gw, String bucket, String key, String versionId, ObjectMeta version, String ifMatch) {
        CopiedObject completed =
                ServerSideMultipartCopy.copy(gw, bucket, key, versionId, bucket, key, version, ifMatch);
        if (completed == null || completed.versionId() == null) {
            return completed == null ? new CopiedObject(null, null, null) : completed;
        }
        Date lastModified = null;
        try {
            Instant made = gw.getObjectVersionMetadata(bucket, key, completed.versionId())
                    .lastModified();
            lastModified = made == null ? null : Date.from(made);
        } catch (RuntimeException e) {
            log.warn(
                    "Restored {}/{} as version {}, but could not read its date", bucket, key, completed.versionId(), e);
        }
        return new CopiedObject(lastModified, completed.versionId(), completed.eTag());
    }

    /** The current file, or null when its HEAD finds nothing, which here means it is deleted. */
    private static ObjectMeta currentOrNull(StorageGateway gw, String bucket, String key) {
        try {
            return gw.getObjectMetadata(bucket, key);
        } catch (StorageException e) {
            if (e.getKind() == StorageException.Kind.SERVICE && e.getStatusCode() == 404) {
                return null;
            }
            throw e;
        }
    }

    /**
     * Checks the caller's pins against what the key shows now. For a deleted file that is the delete
     * marker on top of its history, which is what the listing showed as latest.
     */
    private static void requireStillCurrent(
            StorageGateway gw,
            String bucket,
            String key,
            ObjectMeta current,
            String expectedVersionId,
            String expectedETag) {
        if (expectedVersionId != null) {
            String currentVersionId = current == null ? latestMarkerOf(gw, bucket, key) : versionIdOf(current);
            if (!Objects.equals(expectedVersionId, currentVersionId)) {
                throw WriteConflictException.versionFoundBeforeWrite(expectedVersionId, currentVersionId);
            }
        }
        if (expectedETag != null && (current == null || !gw.capabilities().honoursIfMatch())) {
            String currentETag = current == null ? null : current.eTag();
            if (currentETag == null || !S3Service.sameRevision(expectedETag, currentETag)) {
                throw WriteConflictException.foundBeforeWrite(expectedETag, currentETag);
            }
        }
    }

    /** The delete marker that hides a deleted file, or null when the key has no history at all. */
    private static String latestMarkerOf(StorageGateway gw, String bucket, String key) {
        return gw.listKeyVersionsPage(bucket, key, 1, null, null).versions().stream()
                .filter(entry -> entry.latest() && entry.deleteMarker())
                .map(ObjectVersion::versionId)
                .findFirst()
                .orElse(null);
    }

    /**
     * A HEAD on an object written while the bucket was not versioning sends no version id; the
     * listing calls that version {@code "null"}, so a pin read from the listing compares as that.
     */
    private static String versionIdOf(ObjectMeta current) {
        return current.versionId() == null ? NULL_VERSION_ID : current.versionId();
    }

    private static void requireVersion(String key, String versionId) {
        if (isBlank(key)) {
            throw badRequest("A key is required");
        }
        if (isBlank(versionId)) {
            throw badRequest("A versionId is required");
        }
    }

    private static ResponseStatusException badRequest(String reason) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, reason);
    }

    private static boolean isBlank(String value) {
        return !StringUtils.hasText(value);
    }

    private static String blankToNull(String value) {
        return StringUtils.hasText(value) ? value : null;
    }
}
