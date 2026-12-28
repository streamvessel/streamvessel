package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;

import com.streamvessel.be.provider.federation.FederatedKeysUnavailableException;
import com.streamvessel.be.provider.federation.TestFederatedConnections;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import org.junit.jupiter.api.Test;

/** A federated connection in a server without the Enterprise features, which has nothing to get its keys from. */
class S3ClientProviderWithoutFederatedKeysTest {

    @Test
    void isRefusedWithoutReadingASecret() {
        ConnectionSecrets secrets = mock(ConnectionSecrets.class);
        var provider = new S3ClientProvider(secrets, new StorageEndpointPolicy(true));
        var connection = TestFederatedConnections.federated(1, "https://s3.provider.test");

        assertThatThrownBy(() -> provider.getStorageGateway(connection, null))
                .isInstanceOf(FederatedKeysUnavailableException.class);
        verifyNoInteractions(secrets);
    }
}
