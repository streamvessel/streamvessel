package com.streamvessel.be.service.share.upload;

import com.streamvessel.be.repository.ConnectionShareRepository;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Collection;
import java.util.Comparator;
import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.DataAccessException;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

/**
 * What Upload only recipients sent: recorded when their upload completes, read by the owner alone.
 *
 * A single PUT goes from the browser to the storage, so its completion is learned in two steps. The
 * backend writes a waiting row when it signs the link, and the row is settled when the object is
 * seen with the owner's own credentials: when the web app confirms the PUT, or else at the owner's
 * next read. Only a key with a waiting row can be confirmed, so a person cannot claim a file they
 * did not send. A multipart upload, which the backend completes itself, is recorded at once.
 *
 * Recording never fails an upload: a failure here is logged and the upload goes on.
 */
@Service
@Slf4j
@RequiredArgsConstructor
public class ShareUploadService {

    /** The most files the owner reads per share, newest first. */
    public static final int MAX_FILES_LISTED = 20;

    /** The most waiting rows one owner's read checks with the storage. */
    static final int MAX_SETTLED_PER_READ = 20;

    /** Past this many waiting rows a share's further links are signed without being recorded. */
    static final int MAX_WAITING_PER_SHARE = 1000;

    /** A PUT may still be running when its link expires; a waiting row is dropped only after this. */
    static final Duration UPLOAD_GRACE = Duration.ofHours(1);

    /** An object stamped this much before its link was signed is still taken as the upload. */
    static final Duration CLOCK_SKEW = Duration.ofMinutes(5);

    private final ShareUploadRepository shareUploadRepository;
    private final ConnectionShareRepository connectionShareRepository;
    private final S3ConnectionRepository s3ConnectionRepository;
    private final S3ClientProvider s3ClientProvider;
    private final Clock clock;

    /**
     * Writes a waiting row for each key the caller may only upload to, after its link was signed.
     *
     * @return the keys whose PUT the web app should confirm
     */
    public Set<String> linksSigned(ConnectionAccess access, String bucket, Collection<String> keys, int linkMinutes) {
        try {
            Map<ConnectionShareEntity, List<String>> byShare = keys.stream()
                    .distinct()
                    .flatMap(key -> uploadOnlyShare(access, bucket, key).map(share -> Map.entry(share, key)).stream())
                    .collect(Collectors.groupingBy(
                            Map.Entry::getKey, Collectors.mapping(Map.Entry::getValue, Collectors.toList())));
            Instant now = clock.instant();
            return byShare.entrySet().stream()
                    .flatMap(entry ->
                            recordWaiting(entry.getKey().getId(), bucket, entry.getValue(), now, linkMinutes).stream())
                    .collect(Collectors.toSet());
        } catch (DataAccessException e) {
            log.warn("Could not record an Upload only link; the upload goes on", e);
            return Set.of();
        }
    }

    private List<String> recordWaiting(UUID shareId, String bucket, List<String> keys, Instant now, int linkMinutes) {
        if (shareUploadRepository.countByShareIdAndUploadedAtIsNull(shareId) >= MAX_WAITING_PER_SHARE) {
            log.info("Share {} has {} uploads waiting; this link is not recorded", shareId, MAX_WAITING_PER_SHARE);
            return List.of();
        }
        Map<String, ShareUpload> existing =
                shareUploadRepository.findAllByShareIdAndBucketAndObjectKeyIn(shareId, bucket, keys).stream()
                        .collect(Collectors.toMap(ShareUpload::getObjectKey, Function.identity()));
        List<ShareUpload> rows = keys.stream()
                .map(key -> {
                    // A settled row whose key is signed again describes a file that is gone: the
                    // signing route refuses a taken name to this caller.
                    ShareUpload row = existing.getOrDefault(key, newRow(shareId, bucket, key));
                    row.setSignedAt(now);
                    row.setLinkExpiresAt(now.plus(Duration.ofMinutes(linkMinutes)));
                    row.setSize(null);
                    row.setUploadedAt(null);
                    return row;
                })
                .toList();
        shareUploadRepository.saveAll(rows);
        return keys;
    }

    /** The web app's word that these PUTs succeeded; settles the keys that are waiting, with the owner's credentials. */
    public void confirmed(ConnectionAccess access, String bucket, Collection<String> keys) {
        try {
            Map<ConnectionShareEntity, List<String>> byShare = keys.stream()
                    .distinct()
                    .flatMap(key -> uploadOnlyShare(access, bucket, key).map(share -> Map.entry(share, key)).stream())
                    .collect(Collectors.groupingBy(
                            Map.Entry::getKey, Collectors.mapping(Map.Entry::getValue, Collectors.toList())));
            if (byShare.isEmpty()) {
                return;
            }
            StorageGateway owners = s3ClientProvider.getStorageGateway(access.connection(), bucket);
            Instant now = clock.instant();
            byShare.forEach((share, shareKeys) ->
                    shareUploadRepository
                            .findAllByShareIdAndBucketAndObjectKeyIn(share.getId(), bucket, shareKeys)
                            .stream()
                            .filter(ShareUpload::isWaiting)
                            .forEach(row -> settle(owners, row, now)));
        } catch (DataAccessException e) {
            log.warn("Could not settle a confirmed Upload only upload; the owner's next read will", e);
        }
    }

    /** A multipart upload the backend just completed for the caller. */
    public void multipartCompleted(ConnectionAccess access, String bucket, String key) {
        try {
            Optional<ConnectionShareEntity> share = uploadOnlyShare(access, bucket, key);
            if (share.isEmpty()) {
                return;
            }
            ShareUpload row =
                    shareUploadRepository
                            .findAllByShareIdAndBucketAndObjectKeyIn(share.get().getId(), bucket, List.of(key))
                            .stream()
                            .findFirst()
                            .orElseGet(() -> newRow(share.get().getId(), bucket, key));
            row.setSignedAt(null);
            row.setLinkExpiresAt(null);
            row.setUploadedAt(clock.instant());
            row.setSize(null);
            StorageGateway owners = s3ClientProvider.getStorageGateway(access.connection(), bucket);
            readObject(owners, bucket, key).ifPresent(meta -> {
                row.setSize(meta.contentLength());
                lastModified(meta).ifPresent(row::setUploadedAt);
            });
            shareUploadRepository.save(row);
        } catch (DataAccessException e) {
            log.warn("Could not record an Upload only multipart upload", e);
        }
    }

    /**
     * The owner's read of one share: the last upload and the newest files. Waiting rows are settled
     * first, a bounded number of them. 404 for anyone but the share's owner.
     */
    public ShareUploads uploadsFor(User owner, UUID shareId) {
        ConnectionShareEntity share = connectionShareRepository
                .findByIdAndOwnerUserId(shareId, owner.getId())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Share not found"));
        settleWaiting(owner, share);
        List<ShareUpload> files = shareUploadRepository.findAllByShareIdAndUploadedAtIsNotNullOrderByUploadedAtDesc(
                shareId, PageRequest.of(0, MAX_FILES_LISTED));
        return new ShareUploads(files.isEmpty() ? null : files.getFirst().getUploadedAt(), files);
    }

    private void settleWaiting(User owner, ConnectionShareEntity share) {
        List<ShareUpload> waiting = shareUploadRepository.findAllByShareIdAndUploadedAtIsNullOrderBySignedAtDesc(
                share.getId(), PageRequest.of(0, MAX_SETTLED_PER_READ));
        if (waiting.isEmpty()) {
            return;
        }
        // A deleted connection leaves its shares; nothing can be read through it any more.
        s3ConnectionRepository
                .findByIdAndUserId(share.getConnectionId(), owner.getId())
                .ifPresent(connection -> {
                    Instant now = clock.instant();
                    waiting.forEach(
                            row -> settle(s3ClientProvider.getStorageGateway(connection, row.getBucket()), row, now));
                });
    }

    /** The newest settled upload of each Upload only share among {@code shares}. */
    public Map<UUID, Instant> lastUploads(Collection<ConnectionShareEntity> shares) {
        List<UUID> uploadOnly = shares.stream()
                .filter(share -> share.getPermission() == SharePermission.WRITE_ONLY)
                .map(ConnectionShareEntity::getId)
                .toList();
        if (uploadOnly.isEmpty()) {
            return Map.of();
        }
        return shareUploadRepository.findLastUploads(uploadOnly).stream()
                .collect(Collectors.toMap(
                        ShareUploadRepository.LastUpload::getShareId,
                        ShareUploadRepository.LastUpload::getLastUploadAt));
    }

    /**
     * The share the caller sends {@code key} through, when Upload only is all they hold there: the
     * deepest Upload only scope that reaches it. Empty for an owner, or where the caller can also
     * read, so nothing is recorded about people who can already see the folder.
     */
    Optional<ConnectionShareEntity> uploadOnlyShare(ConnectionAccess access, String bucket, String key) {
        if (access.owner()
                || access.effectiveGrant(Grant.UNRESTRICTED).effectivePermission(bucket, key)
                        != SharePermission.WRITE_ONLY) {
            return Optional.empty();
        }
        return access.shares().stream()
                .filter(share -> share.getPermission() == SharePermission.WRITE_ONLY)
                .filter(share -> new ShareScope(share.getBucket(), share.getKeyPrefix(), share.getPermission())
                        .covers(bucket, key))
                .max(Comparator.comparingInt((ConnectionShareEntity share) ->
                                share.getKeyPrefix().length())
                        .thenComparing(share -> share.getBucket().length()));
    }

    /**
     * Settles a waiting row from what the storage holds: the object, when it was written after the
     * link was signed; otherwise the row is dropped once its link and the grace after it are over.
     */
    private void settle(StorageGateway owners, ShareUpload row, Instant now) {
        Optional<ObjectMeta> meta;
        try {
            meta = Optional.of(owners.getObjectMetadata(row.getBucket(), row.getObjectKey()));
        } catch (StorageException e) {
            if (e.getStatusCode() != HttpStatus.NOT_FOUND.value()) {
                log.info("Could not check an Upload only upload; it stays waiting: {}", e.summary());
                return;
            }
            meta = Optional.empty();
        } catch (RuntimeException e) {
            log.info("Could not check an Upload only upload; it stays waiting", e);
            return;
        }
        Optional<Instant> modified = meta.map(m -> lastModified(m).orElse(now));
        boolean written = modified.isPresent()
                && (row.getSignedAt() == null
                        || !modified.get().isBefore(row.getSignedAt().minus(CLOCK_SKEW)));
        if (written) {
            row.setSize(meta.get().contentLength());
            row.setUploadedAt(modified.get());
            shareUploadRepository.save(row);
        } else if (row.getLinkExpiresAt() == null
                || now.isAfter(row.getLinkExpiresAt().plus(UPLOAD_GRACE))) {
            shareUploadRepository.delete(row);
        }
    }

    private static Optional<ObjectMeta> readObject(StorageGateway owners, String bucket, String key) {
        try {
            return Optional.of(owners.getObjectMetadata(bucket, key));
        } catch (RuntimeException e) {
            log.info("Could not read an Upload only upload's size; it is recorded without one");
            return Optional.empty();
        }
    }

    private static Optional<Instant> lastModified(ObjectMeta meta) {
        return meta.rawMetadata().get("Last-Modified") instanceof Date date
                ? Optional.of(date.toInstant())
                : Optional.empty();
    }

    private static ShareUpload newRow(UUID shareId, String bucket, String key) {
        ShareUpload row = new ShareUpload();
        row.setShareId(shareId);
        row.setBucket(bucket);
        row.setObjectKey(key);
        return row;
    }

    /** One share's uploads as the owner reads them; {@code lastUploadAt} null when none arrived. */
    public record ShareUploads(Instant lastUploadAt, List<ShareUpload> files) {}
}
