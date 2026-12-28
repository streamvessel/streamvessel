package com.streamvessel.be.provider.federation;

import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.CredentialMode;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import java.util.UUID;

/** Federated connection rows the tests start from. */
public final class TestFederatedConnections {

    public static final String ISSUER = "https://console.provider.test";

    private TestFederatedConnections() {}

    /** A saved federated connection of {@code userId} on {@code serviceEndpoint}, issued by {@link #ISSUER}. */
    public static S3ConnectionEntity federated(long userId, String serviceEndpoint) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(UUID.randomUUID());
        connection.setUserId(userId);
        connection.setConnector(Connector.S3);
        connection.setCredentialMode(CredentialMode.FEDERATED);
        connection.setIdentityIssuer(ISSUER);
        connection.setServiceEndpoint(serviceEndpoint);
        return connection;
    }
}
