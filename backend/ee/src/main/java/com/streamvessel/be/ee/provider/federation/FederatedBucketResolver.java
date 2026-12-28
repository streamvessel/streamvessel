package com.streamvessel.be.ee.provider.federation;

import static com.streamvessel.be.util.KeyPrefixes.toFolderPrefix;

import com.streamvessel.be.ee.ConditionalOnEnterprise;
import com.streamvessel.be.ee.provider.federation.BucketNotResolvedException.Reason;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.storage.BucketName;
import com.streamvessel.be.service.storage.StorageException;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

/**
 * Finds the connection a bucket from the provider's console opens on: the user's federated
 * connection, once the provider has said the user may open that bucket at the link's folder. The
 * provider decides by answering a one-key listing of that folder, made through the connection's own
 * gateway with the user's keys, as every other bucket call is. The folder, not the bucket root: a
 * user may list only their own folder in a shared bucket. A listing, not a {@code HeadBucket}: its
 * refusal has a body, so it carries the provider's code and message, and a wrong signing region can
 * be corrected. See ee/docs/design-notes/federated-connections.md.
 */
@Slf4j
@Service
@ConditionalOnEnterprise
@RequiredArgsConstructor
public class FederatedBucketResolver {

    private final FederatedConnectionService federatedConnections;
    private final S3ClientProvider s3ClientProvider;

    /**
     * @param prefix the folder the link opens, or null or empty for the bucket root; listed as the
     *     explorer lists it ({@code GET /api/s3/list/page?path=})
     * @return the id of the user's federated connection, on which {@code bucket} opens
     * @throws BucketNotResolvedException for an invalid name (400), no federated connection (404),
     *     or the provider's NoSuchBucket (404) or AccessDenied (403) for the bucket
     * @throws StorageException for any other storage failure, mapped as on every bucket call
     */
    public UUID resolve(long userId, String bucket, String prefix) {
        if (!BucketName.isValid(bucket)) {
            throw new BucketNotResolvedException(Reason.INVALID_BUCKET_NAME);
        }
        S3ConnectionEntity connection = federatedConnections
                .findForUser(userId)
                .orElseThrow(() -> new BucketNotResolvedException(Reason.NO_FEDERATED_CONNECTION));
        try {
            s3ClientProvider
                    .getStorageGateway(connection, bucket)
                    .listPage(bucket, toFolderPrefix(prefix), "/", 1, null);
        } catch (StorageException e) {
            throw aboutTheBucket(e, connection.getId());
        }
        return connection.getId();
    }

    /**
     * The provider's NoSuchBucket or AccessDenied, or {@code e} itself. A refusal from the key trade
     * (STS) or for the signing region is never about the bucket.
     */
    private static RuntimeException aboutTheBucket(StorageException e, UUID connectionId) {
        if (e.getFailedService() == StorageException.FailedService.STS || e.getRegionMismatch() != null) {
            return e;
        }
        if (e.isNoSuchBucket()) {
            return refused(Reason.NO_SUCH_BUCKET, e, connectionId);
        }
        if (e.isAccessDenied()) {
            return refused(Reason.ACCESS_DENIED, e, connectionId);
        }
        return e;
    }

    private static BucketNotResolvedException refused(Reason reason, StorageException e, UUID connectionId) {
        log.warn("Bucket from the provider's console refused: {}", e.summary());
        return new BucketNotResolvedException(reason, connectionId, e.providerError());
    }
}
