package com.streamvessel.be.ee.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.ee.provider.TestProviderStorageFacts;
import com.streamvessel.be.ee.provider.federation.FederatedSignInRequiredException;
import com.streamvessel.be.ee.provider.federation.WebIdentityTokenSource;
import com.streamvessel.be.ee.provider.lookup.FederatedAccessRevokedException;
import com.streamvessel.be.ee.provider.signer.TokenPurpose;
import com.streamvessel.be.provider.federation.FederatedKeysUnavailableException;
import com.streamvessel.be.provider.federation.TestFederatedConnections;
import com.streamvessel.be.repository.entity.CredentialMode;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.util.MutableClock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;
import software.amazon.awssdk.auth.credentials.AwsSessionCredentials;

class FederatedKeysTest {

    static final String ISSUER = TestFederatedConnections.ISSUER;
    static final String ENDPOINT = "https://s3.provider.test";

    private final MutableClock clock = new MutableClock(Instant.parse("2026-12-10T10:00:00Z"));
    private final WebIdentityTokenSource tokenSource = mock(WebIdentityTokenSource.class);
    private final TradedKeys trade =
            spy(new TradedKeys(new StorageEndpointPolicy(true), clock, new TestProviderStorageFacts()));
    private final AtomicInteger trades = new AtomicInteger();

    @SuppressWarnings("unchecked")
    private final ObjectProvider<WebIdentityTokenSource> tokenSources = mock(ObjectProvider.class);

    private FederatedKeys keys;

    @BeforeEach
    void tradeForEachUsersOwnKeys() {
        when(tokenSources.getIfAvailable()).thenReturn(tokenSource);
        when(tokenSources.getObject()).thenReturn(tokenSource);
        when(tokenSource.tokenFor(anyLong(), anyString(), any())).thenAnswer(call -> "token-of-" + call.getArgument(0));
        doAnswer(call -> keysOf(TestFederatedKeys.userIdOf(call.getArgument(0)), clock.instant()))
                .when(trade)
                .trade(any(TradedKeys.Grant.class), anyString());
        keys = new FederatedKeys(tokenSources, trade, clock);
    }

    @AfterEach
    void unbindTheRequest() {
        RequestContextHolder.resetRequestAttributes();
    }

    /** Keys naming their user and the trade that issued them, lasting what the provider's storage gives. */
    private AwsSessionCredentials keysOf(long userId, Instant now) {
        return AwsSessionCredentials.builder()
                .accessKeyId("AK-" + userId + "-" + trades.incrementAndGet())
                .secretAccessKey("secret-" + userId)
                .sessionToken("session-" + userId)
                .expirationTime(now.plus(TradedKeys.KEY_LIFETIME))
                .build();
    }

    static S3ConnectionEntity federated(long userId) {
        return TestFederatedConnections.federated(userId, ENDPOINT);
    }

    private String accessKeyFor(long userId) {
        return keys.keysFor(federated(userId)).provider().resolveCredentials().accessKeyId();
    }

    @Test
    void eachUserGetsKeysTradedForThemAlone() {
        assertThat(accessKeyFor(1)).startsWith("AK-1-");
        assertThat(accessKeyFor(2)).startsWith("AK-2-");

        verify(trade).trade(TradedKeys.userGrant(ENDPOINT, 1), "token-of-1");
        verify(trade).trade(TradedKeys.userGrant(ENDPOINT, 2), "token-of-2");
    }

    @Test
    void aUsersKeysAreReusedUntilTheyAreDueForRenewal() {
        String first = accessKeyFor(1);
        clock.advance(Duration.ofMinutes(4));

        assertThat(accessKeyFor(1)).isEqualTo(first);
        verify(trade, times(1)).trade(any(TradedKeys.Grant.class), anyString());
    }

    @Test
    void forgettingAUserDropsOnlyTheirKeys() {
        String first = accessKeyFor(1);
        accessKeyFor(2);

        keys.forget(1);

        assertThat(keys.holdsKeysFor(1)).isFalse();
        assertThat(keys.holdsKeysFor(2)).isTrue();
        assertThat(accessKeyFor(1)).isNotEqualTo(first);
    }

    @Test
    void aUserTheProviderRefusesLosesTheirCachedKeys() {
        when(tokenSource.tokenFor(eq(1L), anyString(), any()))
                .thenThrow(new FederatedAccessRevokedException(
                        "carol", FederatedAccessRevokedException.Reason.USER_DISABLED));

        assertThatThrownBy(() -> accessKeyFor(1)).isInstanceOf(FederatedAccessRevokedException.class);
        assertThat(keys.holdsKeysFor(1)).isFalse();
    }

    @Test
    void aUserWhoMustSignInAgainLosesTheirCachedKeys() {
        when(tokenSource.tokenFor(eq(1L), anyString(), any())).thenThrow(new FederatedSignInRequiredException(1));

        assertThatThrownBy(() -> accessKeyFor(1)).isInstanceOf(FederatedSignInRequiredException.class);
        assertThat(keys.holdsKeysFor(1)).isFalse();
    }

    @Test
    void aPolicyTheProviderNoLongerHasDropsTheUsersKeys() {
        doThrow(new com.streamvessel.be.ee.provider.federation.ProviderPolicyMissingException("gone"))
                .when(trade)
                .trade(TradedKeys.userGrant(ENDPOINT, 1), "token-of-1");

        assertThatThrownBy(() -> accessKeyFor(1))
                .isInstanceOf(com.streamvessel.be.ee.provider.federation.ProviderPolicyMissingException.class);
        assertThat(keys.holdsKeysFor(1)).isFalse();
    }

    @Test
    void keysTheStorageCallsExpiredAreTradedAgain() {
        var first = keys.keysFor(federated(1)).provider().resolveCredentials();

        keys.dropRefused(federated(1), first);

        assertThat(accessKeyFor(1)).isNotEqualTo(first.accessKeyId());
    }

    @Test
    void aBurstOfExpiredAnswersTradesOnce() {
        var expired = keys.keysFor(federated(1)).provider().resolveCredentials();
        keys.dropRefused(federated(1), expired);
        String renewed = accessKeyFor(1);

        keys.dropRefused(federated(1), expired);

        assertThat(accessKeyFor(1)).isEqualTo(renewed);
    }

    @Test
    void aUserRevokedAtRenewalGetsNoLinkFromTheirOldKeys() {
        accessKeyFor(1);
        clock.advance(Duration.ofMinutes(6));
        when(tokenSource.tokenFor(eq(1L), anyString(), any()))
                .thenThrow(new FederatedAccessRevokedException(
                        "carol", FederatedAccessRevokedException.Reason.USER_DISABLED));

        assertThatThrownBy(() -> keys.keysFor(federated(1)).linkProvider().resolveCredentials())
                .isInstanceOf(FederatedAccessRevokedException.class);
    }

    @Test
    void anInstallWithNoTokenSourceHasNoKeys() {
        when(tokenSources.getIfAvailable()).thenReturn(null);

        assertThatThrownBy(() -> keys.keysFor(federated(1))).isInstanceOf(FederatedKeysUnavailableException.class);
    }

    @Test
    void aConnectionWithStoredKeysIsNotOneOfThese() {
        S3ConnectionEntity stored = federated(1);
        stored.setCredentialMode(CredentialMode.STORED_KEY);

        assertThatThrownBy(() -> keys.keysFor(stored)).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void aTokenAskedForDuringARequestIsForTheUsersRequest() {
        RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(new MockHttpServletRequest()));

        accessKeyFor(1);

        verify(tokenSource).tokenFor(1, ISSUER, TokenPurpose.USER_REQUEST);
    }

    @Test
    void aTokenAskedForOutsideARequestIsForABackgroundJob() {
        accessKeyFor(1);

        verify(tokenSource).tokenFor(1, ISSUER, TokenPurpose.BACKGROUND_JOB);
    }

    @Test
    void aSessionNobodyAskedForInAnHourIsDroppedWhenAnotherIsAdded() {
        accessKeyFor(1);
        clock.advance(FederatedKeys.IDLE.plusMinutes(1));

        accessKeyFor(2);

        assertThat(keys.holdsKeysFor(1)).isFalse();
        assertThat(keys.holdsKeysFor(2)).isTrue();
    }
}
