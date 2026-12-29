package com.streamvessel.be.recording.archive;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.account.S3ConnectionService;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.web.server.ResponseStatusException;

/** Which connections an archive rule may write to. */
class ArchiveDestinationsTest {

    private static final Instant NOW = Instant.parse("2026-10-31T10:00:00Z");
    private static final UUID DESTINATION = UUID.randomUUID();

    private final S3ConnectionService connections = mock(S3ConnectionService.class);
    private final ConnectionSecrets secrets = mock(ConnectionSecrets.class);
    private final S3ClientProvider clients = new S3ClientProvider(secrets, new StorageEndpointPolicy(true));
    private final ArchiveDestinations destinations =
            new ArchiveDestinations(connections, clients, Clock.fixed(NOW, ZoneOffset.UTC));

    @AfterEach
    void closeClients() {
        clients.shutdown();
    }

    private void connectedTo(Connector connector, String secret) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(DESTINATION);
        connection.setConnector(connector);
        connection.setAccessKey("acmefiles");
        connection.setServiceEndpoint("https://files.example.test");
        when(connections.getConnection(1L, DESTINATION)).thenReturn(connection);
        when(secrets.secretKeyOf(any())).thenReturn(secret);
    }

    @ParameterizedTest
    @EnumSource(
            value = Connector.class,
            names = {"S3", "AZURE"})
    void anS3OrAzureConnectionOpens(Connector connector) {
        connectedTo(connector, "bWFkZSB1cA==");

        assertThat(destinations.open(1L, DESTINATION, "bucket")).isNotNull();
    }

    @ParameterizedTest
    @EnumSource(
            value = Connector.class,
            mode = EnumSource.Mode.EXCLUDE,
            names = {"S3", "AZURE"})
    void anyOtherConnectionIsRefused(Connector connector) {
        connectedTo(connector, "bWFkZSB1cA==");

        assertThatThrownBy(() -> destinations.open(1L, DESTINATION, "bucket"))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("S3 or an Azure connection");
    }

    @ParameterizedTest
    @ValueSource(strings = {"2026-10-31T09:59:59Z", "2026-10-31T09:59Z", "2026-10-31T10:59+01:00", "2026-10-31"})
    void anExpiredSasTokenIsRefusedInWordsForTheOwner(String expiry) {
        connectedTo(Connector.AZURE, "sv=2021-12-02&sp=rwdl&se=" + expiry.replace("+", "%2B") + "&sig=c2lnbmVk");

        assertThatThrownBy(() -> destinations.open(1L, DESTINATION, "bucket"))
                .hasMessage("The destination connection's SAS token has expired. Save a new one on the connection.");
    }

    @Test
    void aSasTokenStillValidOrWithoutAnExpiryOpens() {
        connectedTo(Connector.AZURE, "sv=2021-12-02&sp=rwdl&se=2026-10-31T10:00:01Z&sig=c2lnbmVk");
        assertThat(destinations.open(1L, DESTINATION, "bucket")).isNotNull();

        connectedTo(Connector.AZURE, "sv=2021-12-02&si=policy&sig=c2lnbmVk");
        assertThat(destinations.open(1L, DESTINATION, "bucket")).isNotNull();
    }
}
