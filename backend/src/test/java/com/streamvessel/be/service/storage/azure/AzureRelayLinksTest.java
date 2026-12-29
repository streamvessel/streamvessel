package com.streamvessel.be.service.storage.azure;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.S3ClientProvider;
import java.net.URI;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class AzureRelayLinksTest {

    private static final String BASE = "https://files.example.test/be";
    private static final UUID CONNECTION_ID = UUID.randomUUID();
    private static final AzureAccount ACCOUNT =
            AzureAccount.of("ownername", "https://ownername.blob.example.test", "?sv=2021-12-02&sig=x");
    private static final Instant NOW = Instant.parse("2026-01-01T00:00:00Z");

    private final AzureRelayLinks links =
            new AzureRelayLinks(new EncryptorService("password", 10), "https://files.example.test", "/be");
    private final S3ConnectionRepository connections = mock(S3ConnectionRepository.class);
    private final S3ClientProvider clients = mock(S3ClientProvider.class);
    private final AzureBlobClient client = mock(AzureBlobClient.class);
    private final MockMvc relay = MockMvcBuilders.standaloneSetup(
                    new AzureRelayController(links, connections, clients, Clock.fixed(NOW, ZoneOffset.UTC)))
            .build();

    private static AzureRelayTicket reading(Instant expiresAt) {
        return new AzureRelayTicket(
                AzureRelayTicket.Action.GET, "logs", "dir/ü.txt", expiresAt, "attachment", "text/plain", null);
    }

    private String pathOf(AzureRelayTicket ticket) {
        String url = links.linksFor(CONNECTION_ID, ACCOUNT).apply(ticket);
        assertThat(url).startsWith(BASE + AzureRelayLinks.PATH);
        return url.substring(BASE.length());
    }

    @Test
    void aLinkOpensToExactlyWhatItWasMadeFor() {
        AzureRelayTicket ticket = reading(NOW.plusSeconds(60));
        String token = pathOf(ticket).substring(AzureRelayLinks.PATH.length());

        assertThat(token).matches("[A-Za-z0-9_.-]+");
        assertThat(links.open(token))
                .contains(new AzureRelayLinks.Opened(CONNECTION_ID, AzureRelayLinks.storageOf(ACCOUNT), ticket));
    }

    @Test
    void aTokenChangedOrMadeUpIsNotFound() throws Exception {
        String path = pathOf(reading(NOW.plusSeconds(60)));
        char middle = path.charAt(path.length() / 2);
        String changed = path.substring(0, path.length() / 2)
                + (middle == 'A' ? 'B' : 'A')
                + path.substring(path.length() / 2 + 1);

        relay.perform(get(URI.create(changed))).andExpect(status().isNotFound());
        relay.perform(get(AzureRelayLinks.PATH + "made-up")).andExpect(status().isNotFound());
    }

    @Test
    void anExpiredLinkIsRefusedAsAStorageRefusesOne() throws Exception {
        relay.perform(get(URI.create(pathOf(reading(NOW))))).andExpect(status().isForbidden());
    }

    @Test
    void aLinkEndsWithItsConnection() throws Exception {
        when(connections.findById(CONNECTION_ID)).thenReturn(Optional.empty());

        relay.perform(get(URI.create(pathOf(reading(NOW.plusSeconds(60)))))).andExpect(status().isGone());
    }

    private void connectionLeadsTo(AzureAccount account) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setConnector(Connector.AZURE);
        when(connections.findById(CONNECTION_ID)).thenReturn(Optional.of(connection));
        when(clients.azureRelayClient(connection)).thenReturn(client);
        when(client.account()).thenReturn(account);
    }

    @Test
    void aLinkDoesNotFollowItsConnectionToAnotherAccount() throws Exception {
        connectionLeadsTo(AzureAccount.of("other", "https://other.blob.example.test", "?sv=2021-12-02&sig=x"));

        relay.perform(get(URI.create(pathOf(reading(NOW.plusSeconds(60)))))).andExpect(status().isGone());
        verify(client, never()).send(any());
    }

    @Test
    void aRenewedTokenKeepsTheLinksOfTheSameAccount() {
        AzureAccount renewed =
                AzureAccount.of("ownername", "https://ownername.blob.example.test", "?sv=2021-12-02&sig=y");

        assertThat(AzureRelayLinks.storageOf(renewed)).isEqualTo(AzureRelayLinks.storageOf(ACCOUNT));
    }
}
