package com.streamvessel.be.ee.provider.federation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.provider.ProviderProperties;
import com.streamvessel.be.provider.TestProviderProperties;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.CredentialMode;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.ConnectionRegionHints;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.transaction.PlatformTransactionManager;

class FederatedConnectionServiceTest {

    private static final String ISSUER = "https://console.provider.test";
    private static final String ENDPOINT = "https://s3.provider.test";
    private static final long USER_ID = 7L;

    private final S3ConnectionRepository connections = mock(S3ConnectionRepository.class);
    private final ConnectionRegionHints regionHints = mock(ConnectionRegionHints.class);

    private FederatedConnectionService service(String endpoint, String brandName) {
        var branding =
                new ProviderProperties.Branding(brandName, null, new ProviderProperties.Colors(null, null), null);
        var provider = new ProviderProperties(true, List.of(), endpoint, branding, TestProviderProperties.bridge(true));
        return new FederatedConnectionService(
                connections, regionHints, provider, mock(PlatformTransactionManager.class));
    }

    private void noConnectionYet() {
        when(connections.findByUserIdAndCredentialModeAndIdentityIssuer(USER_ID, CredentialMode.FEDERATED, ISSUER))
                .thenReturn(Optional.empty());
        when(connections.saveAndFlush(any())).thenAnswer(call -> call.getArgument(0));
    }

    @Test
    void aFirstSignInCreatesOneUnscopedFederatedS3ConnectionOnTheProvidersEndpoint() {
        noConnectionYet();

        S3ConnectionEntity created = service(ENDPOINT, "Acme Storage").findOrCreate(USER_ID, ISSUER);

        assertThat(created.getUserId()).isEqualTo(USER_ID);
        assertThat(created.getConnector()).isEqualTo(Connector.S3);
        assertThat(created.getCredentialMode()).isEqualTo(CredentialMode.FEDERATED);
        assertThat(created.isFederated()).isTrue();
        assertThat(created.getIdentityIssuer()).isEqualTo(ISSUER);
        assertThat(created.getServiceEndpoint()).isEqualTo(ENDPOINT);
        assertThat(created.getConnectionName()).isEqualTo("Acme Storage");
        // No keys stored, no scope, and CORS left to the provider.
        assertThat(created.getAccessKey()).isNull();
        assertThat(created.getSecretKey()).isNull();
        assertThat(created.getBucketPath()).isNull();
        assertThat(created.isCorsAllowed()).isFalse();
        assertThat(created.isAssumeRole()).isFalse();
    }

    @Test
    void withoutABrandNameTheConnectionIsCalledStorage() {
        noConnectionYet();

        assertThat(service(ENDPOINT, " ").findOrCreate(USER_ID, ISSUER).getConnectionName())
                .isEqualTo(FederatedConnectionService.DEFAULT_NAME);
    }

    @Test
    void aSecondSignInReusesTheSameConnection() {
        S3ConnectionEntity existing = federated(ENDPOINT);
        when(connections.findByUserIdAndCredentialModeAndIdentityIssuer(USER_ID, CredentialMode.FEDERATED, ISSUER))
                .thenReturn(Optional.of(existing));

        assertThat(service(ENDPOINT, null).findOrCreate(USER_ID, ISSUER)).isSameAs(existing);
        verify(connections, never()).saveAndFlush(any());
        verify(connections, never()).save(any());
        verify(regionHints, never()).forget(any());
    }

    @Test
    void aSignInAfterTheProviderMovedItsEndpointMovesTheConnection() {
        S3ConnectionEntity existing = federated("https://old.provider.test");
        when(connections.findByUserIdAndCredentialModeAndIdentityIssuer(USER_ID, CredentialMode.FEDERATED, ISSUER))
                .thenReturn(Optional.of(existing));
        when(connections.save(existing)).thenReturn(existing);

        S3ConnectionEntity reused = service(ENDPOINT, null).findOrCreate(USER_ID, ISSUER);

        assertThat(reused).isSameAs(existing);
        assertThat(reused.getServiceEndpoint()).isEqualTo(ENDPOINT);
        // Regions learned on the old endpoint are forgotten, as when a user changes theirs.
        verify(regionHints).forget(existing.getId());
        verify(connections, never()).saveAndFlush(any());
    }

    @Test
    void aLostFirstSignInRaceUsesTheWinnersConnection() {
        S3ConnectionEntity winner = federated(ENDPOINT);
        when(connections.findByUserIdAndCredentialModeAndIdentityIssuer(USER_ID, CredentialMode.FEDERATED, ISSUER))
                .thenReturn(Optional.empty())
                .thenReturn(Optional.of(winner));
        when(connections.saveAndFlush(any()))
                .thenThrow(new DataIntegrityViolationException("uq_s3_connections_federated"));

        assertThat(service(ENDPOINT, null).findOrCreate(USER_ID, ISSUER)).isSameAs(winner);
    }

    @Test
    void anInstallWithoutAStorageEndpointCreatesNothing() {
        assertThatThrownBy(() -> service(null, null).findOrCreate(USER_ID, ISSUER))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("provider.storage-endpoint");
        verify(connections, never()).saveAndFlush(any());
    }

    @Test
    void anIssuerIsRequired() {
        assertThatThrownBy(() -> service(ENDPOINT, null).findOrCreate(USER_ID, " "))
                .isInstanceOf(IllegalArgumentException.class);
    }

    private static S3ConnectionEntity federated(String endpoint) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(UUID.randomUUID());
        connection.setUserId(USER_ID);
        connection.setCredentialMode(CredentialMode.FEDERATED);
        connection.setIdentityIssuer(ISSUER);
        connection.setServiceEndpoint(endpoint);
        return connection;
    }
}
