package com.streamvessel.be.service.account;

import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.settings.CreateBucketRequest;
import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.provider.federation.FederatedConnectionLockedException;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.CredentialMode;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.ConnectionRegionHints;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.CorsOutcome;
import com.streamvessel.be.service.CorsService;
import com.streamvessel.be.service.CorsStatus;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;

/**
 * A federated connection is locked: the user cannot edit, test or delete it, and no path runs
 * {@link CorsService} on it.
 */
class S3ConnectionServiceFederatedTest {

    private static final String ORIGIN = HTTPS_APP_STREAMVESSEL_TEST;
    private static final String BUCKET = "photos";
    private static final long OWNER_ID = 1L;
    private static final UUID CONNECTION_ID = UUID.randomUUID();

    private final S3ConnectionRepository repository = mock(S3ConnectionRepository.class);
    private final CorsService corsService = mock(CorsService.class);
    private final S3ClientProvider clientProvider = mock(S3ClientProvider.class);
    private final ConnectionSecrets secrets = mock(ConnectionSecrets.class);
    private final ApplicationEventPublisher events = mock(ApplicationEventPublisher.class);
    private final S3ConnectionService service = new S3ConnectionService(
            repository,
            mock(S3Service.class),
            mock(EncryptorService.class),
            secrets,
            corsService,
            clientProvider,
            mock(ConnectionRegionHints.class),
            events);

    private final S3ConnectionEntity connection = new S3ConnectionEntity();

    @BeforeEach
    void federatedConnection() {
        connection.setId(CONNECTION_ID);
        connection.setUserId(OWNER_ID);
        connection.setConnector(Connector.S3);
        connection.setCredentialMode(CredentialMode.FEDERATED);
        connection.setIdentityIssuer("https://console.provider.test");
        connection.setServiceEndpoint("https://s3.provider.test");
        when(repository.findByIdAndUserId(CONNECTION_ID, OWNER_ID)).thenReturn(Optional.of(connection));
    }

    private static S3ConnectionDto edit() {
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setConnectionId(CONNECTION_ID);
        dto.setConnectionName("Mine now");
        dto.setAccessKey("AKIAEXAMPLE");
        dto.setSecretKey("secret");
        dto.setNewSecretKey(true);
        dto.setServiceEndpoint("https://elsewhere.example");
        dto.setCorsAllowed(true);
        return dto;
    }

    @Test
    void editingIsRefusedAndNothingIsWritten() {
        assertThatThrownBy(() -> service.updateConnection(OWNER_ID, CONNECTION_ID, edit(), ORIGIN))
                .isInstanceOf(FederatedConnectionLockedException.class);

        verify(repository, never()).save(any());
        assertThat(connection.getServiceEndpoint()).isEqualTo("https://s3.provider.test");
        verifyNoInteractions(corsService);
    }

    @Test
    void deletingIsRefusedAndTheRowStays() {
        assertThatThrownBy(() -> service.deleteConnection(OWNER_ID, CONNECTION_ID))
                .isInstanceOf(FederatedConnectionLockedException.class);

        verify(repository, never()).deleteByIdAndUserId(any(), anyLong());
        verifyNoInteractions(events);
    }

    @Test
    void deletingAConnectionWithStoredKeysStillWorks() {
        connection.setCredentialMode(CredentialMode.STORED_KEY);

        service.deleteConnection(OWNER_ID, CONNECTION_ID);

        verify(repository).deleteByIdAndUserId(CONNECTION_ID, OWNER_ID);
    }

    @Test
    void testingItWithOtherKeysIsRefused() {
        assertThatThrownBy(() -> service.checkS3Connection(OWNER_ID, edit()))
                .isInstanceOf(FederatedConnectionLockedException.class);

        verifyNoInteractions(secrets, corsService);
    }

    @Test
    void applyingCorsToEveryBucketWritesNothing() {
        assertThat(service.setCorsForAllBuckets(OWNER_ID, CONNECTION_ID, ORIGIN))
                .isEmpty();

        verifyNoInteractions(corsService, clientProvider);
    }

    @Test
    void applyingCorsToOneBucketReportsTheProviderManagesIt() {
        assertThat(service.setCorsForBucket(OWNER_ID, CONNECTION_ID, BUCKET, ORIGIN))
                .isEqualTo(CorsOutcome.of(BUCKET, CorsStatus.PROVIDER_MANAGED));

        verifyNoInteractions(corsService, clientProvider);
        verify(repository, never()).allowCors(any());
    }

    @Test
    void readingABucketsCorsAsksNothing() {
        assertThat(service.checkCors(ConnectionAccess.asOwner(connection), BUCKET))
                .isEqualTo(CorsOutcome.of(BUCKET, CorsStatus.PROVIDER_MANAGED));

        verifyNoInteractions(corsService, clientProvider);
    }

    @Test
    void aNewBucketIsCreatedWithoutTouchingItsCors() {
        StorageGateway gateway = mock(StorageGateway.class);
        when(clientProvider.getStorageGateway(connection, null)).thenReturn(gateway);

        var created =
                service.createBucket(OWNER_ID, CONNECTION_ID, new CreateBucketRequest("new-bucket", null), ORIGIN);

        verify(gateway).createBucket("new-bucket", null);
        assertThat(created.cors()).isEqualTo(CorsOutcome.of("new-bucket", CorsStatus.PROVIDER_MANAGED));
        verifyNoInteractions(corsService);
    }
}
