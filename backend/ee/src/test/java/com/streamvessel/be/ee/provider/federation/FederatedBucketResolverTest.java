package com.streamvessel.be.ee.provider.federation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.ee.provider.federation.BucketNotResolvedException.Reason;
import com.streamvessel.be.provider.federation.FederatedKeysUnavailableException;
import com.streamvessel.be.provider.federation.TestFederatedConnections;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.storage.ProviderError;
import com.streamvessel.be.service.storage.RegionMismatch;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Optional;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * The provider decides whether a bucket opens, through the connection's own gateway. The gateway
 * here stands in for one built on traded keys, so each answer the provider can give is
 * tested before the trade exists.
 */
class FederatedBucketResolverTest {

    private static final long USER_ID = 5100L;
    private static final String BUCKET = "photos";

    private final FederatedConnectionService federatedConnections = mock(FederatedConnectionService.class);
    private final S3ClientProvider s3ClientProvider = mock(S3ClientProvider.class);
    private final StorageGateway gateway = mock(StorageGateway.class);
    private final FederatedBucketResolver resolver =
            new FederatedBucketResolver(federatedConnections, s3ClientProvider);

    private final S3ConnectionEntity connection =
            TestFederatedConnections.federated(USER_ID, "https://s3.provider.test");

    @BeforeEach
    void theUserSignedInThroughTheProvider() {
        when(federatedConnections.findForUser(USER_ID)).thenReturn(Optional.of(connection));
        when(s3ClientProvider.getStorageGateway(connection, BUCKET)).thenReturn(gateway);
    }

    @Test
    void aBucketTheProviderLetsTheUserOpenResolvesToTheirFederatedConnection() {
        assertThat(resolver.resolve(USER_ID, BUCKET, null)).isEqualTo(connection.getId());

        verify(gateway).listPage(BUCKET, "", "/", 1, null);
    }

    /** The folder the explorer will list, as it lists it: a user may list only their own folder. */
    @ParameterizedTest
    @ValueSource(strings = {"home/carol", "home/carol/"})
    void theLinksFolderIsWhatTheProviderIsAskedAbout(String prefix) {
        assertThat(resolver.resolve(USER_ID, BUCKET, prefix)).isEqualTo(connection.getId());

        verify(gateway).listPage(BUCKET, "home/carol/", "/", 1, null);
    }

    @Test
    void anEmptyFolderIsTheBucketRoot() {
        resolver.resolve(USER_ID, BUCKET, "");

        verify(gateway).listPage(BUCKET, "", "/", 1, null);
    }

    @Test
    void aBucketTheUserCannotSeeIsNotFound() {
        refuseListing(StorageException.service(
                "NoSuchBucket", 404, "Not Found", "The specified bucket does not exist", null, null));

        assertThat(assertRefused(Reason.NO_SUCH_BUCKET).getProviderError())
                .isEqualTo(new ProviderError(404, "The specified bucket does not exist"));
    }

    @Test
    void aBucketTheUserCannotAccessIsForbidden() {
        refuseListing(StorageException.service("AccessDenied", 403, "Forbidden", null));

        assertRefused(Reason.ACCESS_DENIED);
    }

    /** Refusals that are not about the bucket reach StorageExceptionAdvice unchanged. */
    static Stream<StorageException> notAboutTheBucket() {
        return Stream.of(
                StorageException.service("InvalidAccessKeyId", 403, "Forbidden", null),
                StorageException.service("AccessDenied", 403, "Forbidden", null).fromSts(false),
                StorageException.service(
                        "AccessDenied", 403, "Forbidden", null, new RegionMismatch("us-east-1", "eu-central-1")),
                StorageException.client(StorageException.ClientCause.UNREACHABLE, "timed out", null));
    }

    @ParameterizedTest
    @MethodSource("notAboutTheBucket")
    void aRefusalNotAboutTheBucketPassesThrough(StorageException refusal) {
        refuseListing(refusal);

        assertThatThrownBy(() -> resolver.resolve(USER_ID, BUCKET, null)).isSameAs(refusal);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"  ", "ab", "Photos", "my_bucket", "a..b", "-photos", "192.168.1.1", "photos/2026"})
    void anInvalidNameIsRefusedBeforeAnyStorageCall(String bucket) {
        assertThatThrownBy(() -> resolver.resolve(USER_ID, bucket, null))
                .isInstanceOfSatisfying(
                        BucketNotResolvedException.class,
                        refused -> assertThat(refused.getReason()).isEqualTo(Reason.INVALID_BUCKET_NAME));
        verifyNoInteractions(federatedConnections, s3ClientProvider);
    }

    @Test
    void aUserWhoDidNotSignInThroughTheProviderHasNoConnectionToOpenItOn() {
        when(federatedConnections.findForUser(anyLong())).thenReturn(Optional.empty());

        assertThatThrownBy(() -> resolver.resolve(USER_ID, BUCKET, null))
                .isInstanceOfSatisfying(
                        BucketNotResolvedException.class,
                        refused -> assertThat(refused.getReason()).isEqualTo(Reason.NO_FEDERATED_CONNECTION));
        verifyNoInteractions(s3ClientProvider);
    }

    /** Until the trade exists, the keys refusal reaches the caller as on every other call. */
    @Test
    void withoutTradedKeysTheKeysRefusalPassesThrough() {
        var realProvider = new S3ClientProvider(
                new ConnectionSecrets(mock(EncryptorService.class)), new StorageEndpointPolicy(true));
        var untraded = new FederatedBucketResolver(federatedConnections, realProvider);

        assertThatThrownBy(() -> untraded.resolve(USER_ID, BUCKET, null))
                .isInstanceOfSatisfying(
                        FederatedKeysUnavailableException.class,
                        refused -> assertThat(refused.getConnectionId()).isEqualTo(connection.getId()));
    }

    private void refuseListing(StorageException refusal) {
        doThrow(refusal).when(gateway).listPage(BUCKET, "", "/", 1, null);
    }

    private BucketNotResolvedException assertRefused(Reason reason) {
        BucketNotResolvedException refused =
                catchThrowableOfType(BucketNotResolvedException.class, () -> resolver.resolve(USER_ID, BUCKET, null));
        assertThat(refused.getReason()).isEqualTo(reason);
        assertThat(refused.getConnectionId()).isEqualTo(connection.getId());
        return refused;
    }
}
