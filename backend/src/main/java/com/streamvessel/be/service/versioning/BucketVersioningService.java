package com.streamvessel.be.service.versioning;

import com.streamvessel.be.activity.ConnectionActivityAction;
import com.streamvessel.be.activity.ConnectionActivityRecorder;
import com.streamvessel.be.activity.ConnectionActor;
import com.streamvessel.be.controller.dto.BucketVersioningChangeDto;
import com.streamvessel.be.controller.dto.BucketVersioningDto;
import com.streamvessel.be.controller.dto.BucketVersioningRequest;
import com.streamvessel.be.controller.dto.error.ProviderErrorDto;
import com.streamvessel.be.provider.federation.FederatedConnectionLockedException;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.BucketVersioning;
import com.streamvessel.be.service.storage.Endpoints;
import com.streamvessel.be.service.storage.NoncurrentVersionExpiry;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.util.BucketPath;
import java.util.UUID;
import java.util.function.Supplier;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

/**
 * Reads and changes a bucket's versioning. Reading is for the owner or a share recipient; changing
 * is owner-only, and only where the connection reaches the whole bucket, because versioning applies
 * to all of it.
 */
@Service
@RequiredArgsConstructor
public class BucketVersioningService {

    /** The lifecycle rule this app owns in a bucket's configuration; no other rule is touched. */
    public static final String EXPIRY_RULE_ID = "stream-vessel-expire-old-versions";

    private final S3ConnectionService s3ConnectionService;
    private final S3ClientProvider s3ClientProvider;
    private final ApplicationEventPublisher events;
    private final ConnectionActivityRecorder activity;

    public BucketVersioningDto read(ConnectionAccess access, String bucket) {
        requireBucket(bucket);
        ConnectorGuard.requireObjectStorage(access.connection());
        return statusOf(s3ClientProvider.getStorageGateway(access, Grant.UNRESTRICTED, bucket), bucket);
    }

    private static BucketVersioningDto statusOf(StorageGateway gateway, String bucket) {
        try {
            return new BucketVersioningDto(gateway.getBucketVersioning(bucket));
        } catch (StorageException e) {
            if (e.isNotImplemented()) {
                return new BucketVersioningDto(BucketVersioning.NOT_SUPPORTED);
            }
            throw e;
        }
    }

    /**
     * {@link #read}, and for the owner the facts the Maintenance card shows: whether they may change
     * it here, and Object Lock, MFA delete and old-version expiry. Each fact the storage will not
     * give reads as unknown rather than failing the status.
     */
    public BucketVersioningDto describe(ConnectionAccess access, String bucket) {
        if (!access.owner()) {
            return read(access, bucket);
        }
        requireBucket(bucket);
        ConnectorGuard.requireObjectStorage(access.connection());
        S3ConnectionEntity connection = access.connection();
        StorageGateway gateway = s3ClientProvider.getStorageGateway(access, Grant.UNRESTRICTED, bucket);
        BucketVersioning status = statusOf(gateway, bucket).status();
        boolean managedByProvider = connection.isFederated() || isBackblaze(connection.getServiceEndpoint());
        if (status == BucketVersioning.NOT_SUPPORTED || status == BucketVersioning.NOT_REPORTED) {
            return new BucketVersioningDto(status, false, managedByProvider, null, null, null, null);
        }
        Boolean mfaDelete = fact(() -> gateway.isMfaDeleteOn(bucket));
        Boolean objectLock = fact(() -> gateway.isObjectLockOn(bucket));
        boolean canChange = !managedByProvider
                && BucketPath.parse(connection.getBucketPath()).reachesWholeBucket(bucket)
                && !Boolean.TRUE.equals(objectLock)
                && !Boolean.TRUE.equals(mfaDelete);
        OldVersionExpiry expiry;
        Integer days = null;
        try {
            NoncurrentVersionExpiry lifecycle = gateway.readNoncurrentVersionExpiry(bucket);
            expiry = lifecycle.expires() ? OldVersionExpiry.EXPIRES : OldVersionExpiry.KEPT_UNTIL_DELETED;
            days = lifecycle.days();
        } catch (StorageException e) {
            expiry = e.isNotImplemented() ? OldVersionExpiry.NOT_SUPPORTED : OldVersionExpiry.FAILED;
        }
        return new BucketVersioningDto(status, canChange, managedByProvider, mfaDelete, objectLock, expiry, days);
    }

    /** A fact about the bucket, or null when the storage refuses or lacks the call. */
    private static Boolean fact(Supplier<Boolean> read) {
        try {
            return read.get();
        } catch (StorageException e) {
            return e.isNotImplemented() ? Boolean.FALSE : null;
        }
    }

    /** Backblaze B2 keeps every bucket versioned and documents no call to change it. */
    static boolean isBackblaze(String endpoint) {
        if (endpoint == null || endpoint.isBlank()) {
            return false;
        }
        String host;
        try {
            host = Endpoints.toUri(endpoint).getHost();
        } catch (IllegalArgumentException malformed) {
            return false;
        }
        return host != null && (host.equals("backblazeb2.com") || host.endsWith(".backblazeb2.com"));
    }

    /**
     * Turns versioning on with the expiry asked for, or suspends it. A stranger or a recipient gets
     * the 404 every owner-only route gives. On a scoped connection another bucket is
     * {@code 403 OUT_OF_SCOPE} and a scope on a folder is {@code 403 ScopedConnection}. A storage that
     * answers 501 is {@code 422 VersioningNotSupported}. A provider's own connection on a dedicated
     * install is {@code 403 FederatedConnectionLocked}.
     */
    public BucketVersioningChangeDto change(
            Long userId, UUID connectionId, String bucket, BucketVersioningRequest request) {
        requireBucket(bucket);
        S3ConnectionEntity connection = s3ConnectionService.getConnection(userId, connectionId);
        ConnectorGuard.requireS3(connection);
        if (connection.isFederated()) {
            // The provider manages its own connection, and with it the bucket's versioning.
            throw new FederatedConnectionLockedException(connectionId);
        }
        BucketPath scope = BucketPath.parse(connection.getBucketPath());
        if (scope.isScoped()) {
            if (!scope.bucket().equals(bucket)) {
                throw ScopeDeniedException.outOfScope();
            }
            if (!scope.prefix().isEmpty()) {
                throw new ScopedConnectionException();
            }
        }
        StorageGateway gateway = s3ClientProvider.getStorageGateway(connection, bucket);
        boolean enabled = request.enabled();
        // Turning on a bucket that is already on sends no toggle and records no activity: nothing was turned on.
        boolean alreadyOn = enabled && isOn(gateway, bucket);
        if (!alreadyOn) {
            try {
                gateway.setBucketVersioning(bucket, enabled);
            } catch (StorageException e) {
                throw e.isNotImplemented() ? new VersioningNotSupportedException(e) : e;
            }
            activity.recordDone(
                    ConnectionActor.owner(connectionId, userId),
                    enabled
                            ? ConnectionActivityAction.VERSIONING_TURNED_ON
                            : ConnectionActivityAction.VERSIONING_SUSPENDED,
                    bucket,
                    null,
                    null,
                    null);
        }
        if (!enabled) {
            return new BucketVersioningChangeDto(BucketVersioning.SUSPENDED, OldVersionExpiry.UNCHANGED, null, null);
        }
        // Already on or turned on now, the bucket keeps versions: open requests for it are answered either way.
        events.publishEvent(new BucketVersioningTurnedOn(userId, connectionId, bucket));
        Integer days = request.expireOldVersionsAfterDays();
        try {
            gateway.expireNoncurrentVersions(bucket, EXPIRY_RULE_ID, days);
        } catch (StorageException e) {
            if (e.isNotImplemented()) {
                return new BucketVersioningChangeDto(BucketVersioning.ON, OldVersionExpiry.NOT_SUPPORTED, null, null);
            }
            if (e.providerError() == null) {
                throw e;
            }
            // Versioning is already on; answering the refusal as a failure would say it is not.
            return new BucketVersioningChangeDto(
                    BucketVersioning.ON, OldVersionExpiry.FAILED, null, ProviderErrorDto.from(e.providerError()));
        }
        return days == null
                ? new BucketVersioningChangeDto(BucketVersioning.ON, OldVersionExpiry.KEPT_UNTIL_DELETED, null, null)
                : new BucketVersioningChangeDto(BucketVersioning.ON, OldVersionExpiry.EXPIRES, days, null);
    }

    /** Whether the bucket keeps versions now; a status that cannot be read counts as not on, so the toggle is sent. */
    private static boolean isOn(StorageGateway gateway, String bucket) {
        try {
            return gateway.getBucketVersioning(bucket) == BucketVersioning.ON;
        } catch (StorageException e) {
            return false;
        }
    }

    private static void requireBucket(String bucket) {
        if (bucket == null || bucket.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "A bucket is required");
        }
    }
}
