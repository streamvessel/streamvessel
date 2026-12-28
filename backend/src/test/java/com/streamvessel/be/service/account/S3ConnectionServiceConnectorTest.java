package com.streamvessel.be.service.account;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.ConnectionRegionHints;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.CorsService;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import java.util.Optional;
import java.util.UUID;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.ObjectMapper;

/**
 * Which fields a connection needs depends on its connector, and every S3-only path refuses a row
 * that is not one. The check is a plain refusal in the service rather than a constraint on the
 * DTO: the required set is conditional, and nothing in this codebase validates conditionally
 * through bean validation.
 */
class S3ConnectionServiceConnectorTest {

    private static final UUID CONNECTION_ID = UUID.fromString("11111111-2222-3333-4444-555555555555");

    private final S3ConnectionRepository repository = mock(S3ConnectionRepository.class);
    private final S3Service s3Service = mock(S3Service.class);
    private final ConnectionSecrets connectionSecrets = mock(ConnectionSecrets.class);
    private final S3ClientProvider clientProvider = mock(S3ClientProvider.class);
    private final EncryptorService encryptorService = mock(EncryptorService.class);
    private final CorsService corsService = mock(CorsService.class);
    private final S3ConnectionService service = new S3ConnectionService(
            repository,
            s3Service,
            encryptorService,
            connectionSecrets,
            corsService,
            clientProvider,
            mock(ConnectionRegionHints.class),
            mock(ApplicationEventPublisher.class));

    private static S3ConnectionDto s3Dto() {
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setConnectionName("n");
        dto.setAccessKey("k");
        dto.setSecretKey("s");
        dto.setServiceEndpoint("https://s3.example.invalid");
        return dto;
    }

    private static S3ConnectionDto githubDto() {
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setConnector(Connector.GITHUB);
        dto.setConnectionName("n");
        dto.setAccount("octocat");
        return dto;
    }

    private void savesWhatItIsGiven() {
        when(repository.save(any())).thenAnswer(call -> call.getArgument(0));
    }

    private static void assertBadRequest(ThrowingCallable call) {
        assertThatThrownBy(call)
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);
    }

    @Test
    void anS3ConnectionStillNeedsAnAccessKey() {
        S3ConnectionDto dto = s3Dto();
        dto.setAccessKey(null);

        assertBadRequest(() -> service.createConnection(1L, dto, null));
        verify(repository, never()).save(any());
    }

    @Test
    void anS3ConnectionStillNeedsAnEndpoint() {
        S3ConnectionDto dto = s3Dto();
        dto.setServiceEndpoint(null);

        assertBadRequest(() -> service.createConnection(1L, dto, null));
        verify(repository, never()).save(any());
    }

    // The connect-time guard would refuse it anyway; refusing the save is what tells the user why.
    @Test
    void anS3ConnectionIsRefusedAnEndpointThePolicyRefuses() {
        S3ConnectionDto dto = s3Dto();
        dto.setServiceEndpoint("http://169.254.169.254");
        when(clientProvider.endpointRefusal("http://169.254.169.254"))
                .thenReturn(Optional.of("The service endpoint must be reachable on the public internet"));

        assertBadRequest(() -> service.createConnection(1L, dto, null));
        verify(repository, never()).save(any());
    }

    // Blank is not missing: the client provider reads null or blank as AWS's global endpoint,
    // and the annotation this replaced accepted an empty string.
    @Test
    void aBlankEndpointIsTheAwsGlobalOneRatherThanAMissingValue() {
        savesWhatItIsGiven();
        S3ConnectionDto dto = s3Dto();
        dto.setServiceEndpoint("");

        service.createConnection(1L, dto, null);

        verify(repository).save(any());
    }

    // A Zoom row's tokens come from the sign-in; one made through this body would have none.
    @Test
    void aZoomConnectionIsNeverCreatedFromTheGenericBody() {
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setConnector(Connector.ZOOM);
        dto.setConnectionName("n");
        dto.setAccount("someone@zoom.test");

        assertBadRequest(() -> service.createConnection(1L, dto, null));
        verify(repository, never()).save(any());
    }

    @Test
    void anOAuthConnectionCarriesItsConnectorAndAccountAndNoCredentials() {
        savesWhatItIsGiven();

        S3ConnectionEntity saved = service.createOAuthConnection(1L, Connector.ZOOM, "Zoom", "someone@zoom.test");

        assertThat(saved.getConnector()).isEqualTo(Connector.ZOOM);
        assertThat(saved.getAccount()).isEqualTo("someone@zoom.test");
        assertThat(saved.getUserId()).isEqualTo(1L);
        assertThat(saved.getAccessKey()).isNull();
        assertThat(saved.getSecretKey()).isNull();
        assertThat(saved.isCorsAllowed()).isFalse();
    }

    // The column stopped being NOT NULL, so nothing below refuses this any more: the row would
    // save and every later operation would report a secret it cannot read.
    @Test
    void anS3ConnectionNeedsItsSecretWhenItIsCreated() {
        S3ConnectionDto dto = s3Dto();
        dto.setSecretKey(null);

        assertBadRequest(() -> service.createConnection(1L, dto, null));
        verify(repository, never()).save(any());
    }

    @Test
    void anUpdateMayStillOmitTheSecretToKeepTheStoredOne() {
        S3ConnectionEntity stored = new S3ConnectionEntity();
        stored.setId(CONNECTION_ID);
        stored.setUserId(1L);
        when(repository.findByIdAndUserId(CONNECTION_ID, 1L)).thenReturn(Optional.of(stored));
        savesWhatItIsGiven();
        S3ConnectionDto dto = s3Dto();
        dto.setSecretKey(null);

        service.updateConnection(1L, CONNECTION_ID, dto, null);

        verify(repository).save(any());
    }

    // The probe builds its own client, so it has to ask the same question the save path asks.
    @Test
    void probingWithNoAccessKeyIsRefusedRatherThanReachingTheSdk() {
        S3ConnectionDto dto = s3Dto();
        dto.setAccessKey(null);

        assertBadRequest(() -> service.checkS3Connection(1L, dto));
        verifyNoInteractions(clientProvider);
    }

    // Nothing can ever use them: no S3 path serves this row, and an update of it is refused, so
    // they could not be cleared either.
    @Test
    void aConnectionThatIsNotS3KeepsNoCredentialsItWasSent() {
        savesWhatItIsGiven();
        S3ConnectionDto dto = githubDto();
        dto.setAccessKey("k");
        dto.setSecretKey("s");
        dto.setServiceEndpoint("https://s3.example.invalid");

        service.createConnection(1L, dto, null);

        ArgumentCaptor<S3ConnectionEntity> saved = ArgumentCaptor.forClass(S3ConnectionEntity.class);
        verify(repository).save(saved.capture());
        assertThat(saved.getValue().getAccessKey()).isNull();
        assertThat(saved.getValue().getSecretKey()).isNull();
        assertThat(saved.getValue().getServiceEndpoint()).isNull();
    }

    /** The one thing the issue asks for: a row that is not S3-shaped can exist at all. */
    @Test
    void aGithubConnectionIsCreatedWithNoCredentialsAtAll() {
        savesWhatItIsGiven();

        S3ConnectionEntity saved =
                service.createConnection(1L, githubDto(), null).connection();

        assertThat(saved.getConnector()).isEqualTo(Connector.GITHUB);
        assertThat(saved.getAccount()).isEqualTo("octocat");
        assertThat(saved.getAccessKey()).isNull();
        assertThat(saved.getServiceEndpoint()).isNull();
        assertThat(saved.getSecretKey()).isNull();
        verifyNoInteractions(encryptorService);
    }

    @Test
    void aGithubConnectionNeedsTheAccountItBelongsTo() {
        S3ConnectionDto dto = githubDto();
        dto.setAccount(null);

        assertBadRequest(() -> service.createConnection(1L, dto, null));
        verify(repository, never()).save(any());
    }

    /**
     * CORS is a bucket setting. Asking for it on a connector with no buckets would otherwise reach
     * the credential chokepoint after the row had already been written.
     */
    @Test
    void aGithubConnectionConfiguresNoBucketCors() {
        savesWhatItIsGiven();
        S3ConnectionDto dto = githubDto();
        dto.setCorsAllowed(true);

        S3ConnectionEntity saved =
                service.createConnection(1L, dto, "https://app.example.invalid").connection();

        assertThat(saved.isCorsAllowed()).isFalse();
        verifyNoInteractions(corsService);
    }

    /**
     * Refused for the row, not field by field: the update writes every credential field
     * unconditionally and can fire a CORS reconcile, so a non-S3 row sent through it would be
     * corrupted and then used to build a client.
     */
    @Test
    void updatingAConnectionThatIsNotS3IsRefusedOutright() {
        S3ConnectionEntity stored = new S3ConnectionEntity();
        stored.setId(CONNECTION_ID);
        stored.setConnector(Connector.GITHUB);
        when(repository.findByIdAndUserId(CONNECTION_ID, 1L)).thenReturn(Optional.of(stored));

        assertBadRequest(() -> service.updateConnection(1L, CONNECTION_ID, githubDto(), null));
        verify(repository, never()).save(any());
    }

    /**
     * The connector is decided when the row is created. An update that claims another one must not
     * turn a working S3 connection into a row no S3 path will serve.
     */
    @Test
    void anUpdateCannotChangeTheConnectorOfAStoredConnection() {
        savesWhatItIsGiven();
        S3ConnectionEntity stored = new S3ConnectionEntity();
        stored.setId(CONNECTION_ID);
        when(repository.findByIdAndUserId(CONNECTION_ID, 1L)).thenReturn(Optional.of(stored));
        S3ConnectionDto dto = s3Dto();
        dto.setConnector(Connector.GITHUB);

        service.updateConnection(1L, CONNECTION_ID, dto, null);

        assertThat(stored.getConnector()).isEqualTo(Connector.S3);
    }

    /**
     * Its own guard, because it can take the secret straight from the request instead of the store
     * and so reaches a client without passing {@code ConnectionSecrets}.
     */
    @Test
    void testingAConnectionThatIsNotS3IsRefusedBeforeAnyClientIsBuilt() {
        assertBadRequest(() -> service.checkS3Connection(1L, githubDto()));

        // any(), not anyString(): a connector with no credentials has a null key and a null
        // endpoint, which anyString() does not match, so the call would slip past unnoticed.
        verify(clientProvider, never()).createGeneralGateway(any(), any(), any(), any(), any());
    }

    /**
     * The stored row decides. A body naming no connector still arrives naming one — the field is
     * initialised to S3 and its creator reads a null as S3 — so reading the request first leaves
     * the stored row unreachable and tests a GitHub connection as though it were an S3 one.
     */
    @Test
    void testingAStoredConnectionThatIsNotS3IsRefusedWhenTheBodyNamesNoConnector() {
        S3ConnectionEntity stored = new S3ConnectionEntity();
        stored.setId(CONNECTION_ID);
        stored.setConnector(Connector.GITHUB);
        when(repository.findByIdAndUserId(CONNECTION_ID, 1L)).thenReturn(Optional.of(stored));
        S3ConnectionDto body = new ObjectMapper().readValue("""
                        {
                          "connectionId": "11111111-2222-3333-4444-555555555555",
                          "connectionName": "n",
                          "newSecretKey": true,
                          "secretKey": "x"
                        }
                        """, S3ConnectionDto.class);

        assertBadRequest(() -> service.checkS3Connection(1L, body));
        verify(clientProvider, never()).createGeneralGateway(any(), any(), any(), any(), any());
    }

    /**
     * A scoped connection answers out of its own scope without building a client, so the guard has
     * to sit on the listing itself and not only on the credential the unscoped path reaches.
     */
    @Test
    void listingTheBucketsOfAScopedConnectionThatIsNotS3IsRefused() {
        S3ConnectionEntity stored = new S3ConnectionEntity();
        stored.setId(CONNECTION_ID);
        stored.setConnector(Connector.GITHUB);
        stored.setBucketPath("b/");

        assertBadRequest(() -> service.getConnectionBuckets(stored));
        verifyNoInteractions(clientProvider, connectionSecrets, s3Service);
    }

    /**
     * The refusal says which connector it found, or the user is told only that something is wrong
     * with a connection they can see is a GitHub one.
     */
    @Test
    void theRefusalNamesTheConnectorItFound() {
        assertThatThrownBy(() -> service.checkS3Connection(1L, githubDto())).hasMessageContaining("github");
    }
}
