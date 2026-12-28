package com.streamvessel.be.ee.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.when;

import com.streamvessel.be.ee.provider.TestProviderStorageFacts;
import com.streamvessel.be.ee.provider.federation.BucketNotResolvedException;
import com.streamvessel.be.ee.provider.federation.FederatedBucketResolver;
import com.streamvessel.be.ee.provider.federation.FederatedConnectionService;
import com.streamvessel.be.ee.provider.federation.WebIdentityTokenSource;
import com.streamvessel.be.ee.service.FederatedKeys;
import com.streamvessel.be.ee.service.TestFederatedKeys;
import com.streamvessel.be.ee.service.TradedKeys;
import com.streamvessel.be.integration.AbstractMiniStackGatewayIT;
import com.streamvessel.be.integration.MiniStackSupport;
import com.streamvessel.be.provider.federation.TestFederatedConnections;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.RoleSessionOpener;
import com.streamvessel.be.service.S3ClientProvider;
import java.time.Clock;
import java.time.Instant;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.auth.credentials.AwsSessionCredentials;

/**
 * A real listing decides, through the gateway S3ClientProvider builds for the federated
 * connection. The trade is faked: {@link TradedKeys} hands out MiniStack's own keys as the user's,
 * so everything from {@link FederatedKeys} on is real.
 */
class FederatedBucketResolveIT extends AbstractMiniStackGatewayIT {

    private static final long USER_ID = 5101L;
    private static final String BUCKET = "federated-resolve";

    /** One per JVM, as in AbstractMiniStackGatewayIT: a provider holds its own client cache. */
    private static final S3ConnectionEntity CONNECTION =
            TestFederatedConnections.federated(USER_ID, MiniStackSupport.CONTAINER.getEndpoint());

    private static final FederatedBucketResolver RESOLVER = resolver();

    private static FederatedBucketResolver resolver() {
        StorageEndpointPolicy endpoints = new StorageEndpointPolicy(true);
        TradedKeys fakeTrade = spy(new TradedKeys(endpoints, Clock.systemUTC(), new TestProviderStorageFacts()));
        doAnswer(call -> AwsSessionCredentials.builder()
                        .accessKeyId(MiniStackSupport.CONTAINER.getAccessKey())
                        .secretAccessKey(MiniStackSupport.CONTAINER.getSecretKey())
                        .sessionToken("traded-session")
                        .expirationTime(Instant.now().plus(TradedKeys.KEY_LIFETIME))
                        .build())
                .when(fakeTrade)
                .trade(any(TradedKeys.Grant.class), anyString());
        WebIdentityTokenSource tokenSource = (userId, issuer, purpose) -> "token";

        Clock clock = Clock.systemUTC();
        FederatedConnectionService federatedConnections = mock(FederatedConnectionService.class);
        when(federatedConnections.findForUser(USER_ID)).thenReturn(Optional.of(CONNECTION));
        return new FederatedBucketResolver(
                federatedConnections,
                new S3ClientProvider(
                        mock(ConnectionSecrets.class),
                        endpoints,
                        null,
                        new RoleSessionOpener(endpoints),
                        new FederatedKeys(TestFederatedKeys.tokenSources(tokenSource), fakeTrade, clock),
                        clock));
    }

    @Test
    void anExistingBucketResolvesToTheConnection() {
        freshBucket(BUCKET);

        assertThat(RESOLVER.resolve(USER_ID, BUCKET, null)).isEqualTo(CONNECTION.getId());
    }

    /** A folder with nothing in it yet still opens: the explorer shows it empty. */
    @Test
    void aFolderWithNothingInItResolvesToTheConnection() {
        freshBucket(BUCKET);

        assertThat(RESOLVER.resolve(USER_ID, BUCKET, "home/carol")).isEqualTo(CONNECTION.getId());
    }

    @Test
    void aMissingBucketIsNoSuchBucket() {
        assertThatThrownBy(() -> RESOLVER.resolve(USER_ID, "federated-resolve-missing", null))
                .isInstanceOfSatisfying(BucketNotResolvedException.class, refused -> {
                    assertThat(refused.getReason()).isEqualTo(BucketNotResolvedException.Reason.NO_SUCH_BUCKET);
                    assertThat(refused.getProviderError().status()).isEqualTo(404);
                });
    }
}
