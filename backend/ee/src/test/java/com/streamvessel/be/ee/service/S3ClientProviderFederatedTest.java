package com.streamvessel.be.ee.service;

import static com.streamvessel.be.ee.service.FederatedKeysTest.federated;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.ee.provider.TestProviderStorageFacts;
import com.streamvessel.be.ee.provider.federation.FederatedSignInRequiredException;
import com.streamvessel.be.ee.provider.federation.WebIdentityTokenSource;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.RoleSessionOpener;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.storage.StorageGateway;
import java.time.Clock;
import java.time.Instant;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.auth.credentials.AwsSessionCredentials;

/**
 * A federated connection signs every request and link with its owner's keys, through a client
 * shared by everyone on the endpoint. Links are signed locally, so no request leaves the test.
 */
class S3ClientProviderFederatedTest {

    private final ConnectionSecrets secrets = mock(ConnectionSecrets.class);
    private final WebIdentityTokenSource tokenSource = mock(WebIdentityTokenSource.class);
    private final TradedKeys trade =
            spy(new TradedKeys(new StorageEndpointPolicy(true), Clock.systemUTC(), new TestProviderStorageFacts()));
    private final StorageEndpointPolicy policy = new StorageEndpointPolicy(true);
    private final S3ClientProvider provider;

    S3ClientProviderFederatedTest() {

        when(tokenSource.tokenFor(anyLong(), anyString(), any())).thenReturn("token");
        doAnswer(call -> {
                    TradedKeys.Grant grant = call.getArgument(0);
                    long userId = TestFederatedKeys.userIdOf(grant);
                    return AwsSessionCredentials.builder()
                            .accessKeyId("AKUSER" + userId)
                            .secretAccessKey("secret-" + userId)
                            .sessionToken("session-of-" + userId)
                            .expirationTime(Instant.now().plus(TradedKeys.KEY_LIFETIME))
                            .build();
                })
                .when(trade)
                .trade(any(TradedKeys.Grant.class), anyString());
        Clock clock = Clock.systemUTC();
        provider = new S3ClientProvider(
                secrets,
                policy,
                null,
                new RoleSessionOpener(policy),
                new FederatedKeys(TestFederatedKeys.tokenSources(tokenSource), trade, clock),
                clock);
    }

    @AfterEach
    void closeClients() {
        provider.shutdown();
    }

    private static S3ConnectionEntity onRegion(long userId) {
        S3ConnectionEntity connection = federated(userId);
        // A chosen region signs links without asking the endpoint for one.
        connection.setRegion("us-east-1");
        return connection;
    }

    @Test
    void eachUsersLinksAreSignedWithTheirOwnKeys() {
        String alice = provider.getStorageGateway(onRegion(1), null).presignGet("b", "k", 5, null, null);
        String bob = provider.getStorageGateway(onRegion(2), null).presignGet("b", "k", 5, null, null);

        assertThat(alice).contains("X-Amz-Credential=AKUSER1%2F").contains("X-Amz-Security-Token=session-of-1");
        assertThat(bob).contains("X-Amz-Credential=AKUSER2%2F").contains("X-Amz-Security-Token=session-of-2");
        verifyNoInteractions(secrets);
    }

    @Test
    void aLinkLastsNoLongerThanTheUsersKeys() {
        StorageGateway gateway = provider.getStorageGateway(onRegion(1), null);

        assertThat(gateway.effectivePresignMinutes(60)).isLessThanOrEqualTo((int) TradedKeys.KEY_LIFETIME.toMinutes());
    }

    @Test
    void aRefusedTradeSurfacesFromTheLinkAsItself() {
        when(tokenSource.tokenFor(anyLong(), anyString(), any())).thenThrow(new FederatedSignInRequiredException(1));

        assertThatThrownBy(() -> provider.getStorageGateway(onRegion(1), null).presignGet("b", "k", 5, null, null))
                .isInstanceOf(FederatedSignInRequiredException.class);
    }

    @Test
    void aRefusedTradeSurfacesFromARequestAsItself() {
        when(tokenSource.tokenFor(anyLong(), anyString(), any())).thenThrow(new FederatedSignInRequiredException(1));
        S3ConnectionEntity connection = onRegion(1);
        // Nothing listens here; the request fails while it is signed, before any connect.
        connection.setServiceEndpoint("http://127.0.0.1:9");

        assertThatThrownBy(() -> provider.getStorageGateway(connection, null).listBuckets())
                .isInstanceOf(FederatedSignInRequiredException.class);
    }

    @Test
    void anotherServicesCredentialsAreTheUsersKeys() {
        assertThat(provider.credentialsFor(onRegion(3))
                        .provider()
                        .resolveCredentials()
                        .accessKeyId())
                .isEqualTo("AKUSER3");
    }
}
