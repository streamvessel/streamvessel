package com.streamvessel.be.service.account;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.settings.CreateBucketRequest;
import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.BucketCreationException;
import com.streamvessel.be.service.ConnectionRegionHints;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.CorsOutcome;
import com.streamvessel.be.service.CorsService;
import com.streamvessel.be.service.CorsStatus;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.model.ConnectionTestResult;
import com.streamvessel.be.service.storage.BucketInfo;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.azure.AzureAccount;
import com.streamvessel.be.service.storage.azure.AzureStorageGateway;
import java.util.Date;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.web.server.ResponseStatusException;

class S3ConnectionServiceAzureTest {

    private static final UUID CONNECTION_ID = UUID.randomUUID();
    private static final String ORIGIN = "https://files.example.test";
    private static final String KEY = "c2VjcmV0";

    private final S3ConnectionRepository repository = mock(S3ConnectionRepository.class);
    private final S3Service s3Service = mock(S3Service.class);
    private final ConnectionSecrets connectionSecrets = mock(ConnectionSecrets.class);
    private final S3ClientProvider clientProvider = mock(S3ClientProvider.class);
    private final EncryptorService encryptor = new EncryptorService("password", 10);
    private final CorsService corsService = mock(CorsService.class);
    private final S3ConnectionService service = new S3ConnectionService(
            repository,
            s3Service,
            encryptor,
            connectionSecrets,
            corsService,
            clientProvider,
            mock(ConnectionRegionHints.class),
            mock(ApplicationEventPublisher.class));

    @BeforeEach
    void savesWhatItIsGiven() {
        when(repository.save(any())).thenAnswer(call -> call.getArgument(0));
        when(clientProvider.endpointRefusal(any())).thenReturn(Optional.empty());
    }

    private static S3ConnectionDto dto() {
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setConnector(Connector.AZURE);
        dto.setConnectionName("n");
        dto.setAccessKey(" Logs1 ");
        dto.setSecretKey(KEY);
        return dto;
    }

    private S3ConnectionEntity stored() {
        S3ConnectionEntity stored = new S3ConnectionEntity();
        stored.setId(CONNECTION_ID);
        stored.setConnector(Connector.AZURE);
        stored.setAccessKey("logs1");
        stored.setServiceEndpoint("https://logs1.blob.core.windows.net");
        when(repository.findByIdAndUserId(CONNECTION_ID, 1L)).thenReturn(Optional.of(stored));
        return stored;
    }

    @Test
    void savesTheAccountItsAddressAndTheSecretEncrypted() {
        S3ConnectionDto dto = dto("?sv=2021-12-02&sig=abc");

        S3ConnectionEntity saved = service.createConnection(1L, dto, null).connection();

        assertThat(saved.getConnector()).isEqualTo(Connector.AZURE);
        assertThat(saved.getAccessKey()).isEqualTo("logs1");
        // Never blank, which everywhere else means AWS.
        assertThat(saved.getServiceEndpoint()).isEqualTo("https://logs1.blob.core.windows.net");
        assertThat(saved.getSecretKey()).startsWith("v2:").doesNotContain("abc");
        assertThat(encryptor.decrypt(saved.getSecretKey(), saved.getSalt())).isEqualTo("sv=2021-12-02&sig=abc");
    }

    @Test
    void theLongestSecretStillFitsItsColumnEncrypted() {
        S3ConnectionDto dto = dto("sig=" + "x".repeat(2044));

        assertThat(service.createConnection(1L, dto, null).connection().getSecretKey())
                .hasSizeLessThanOrEqualTo(4096);
    }

    @Test
    void namesTheFieldItRefuses() {
        S3ConnectionDto badName = dto();
        badName.setAccessKey("my account");
        S3ConnectionDto badEndpoint = dto();
        badEndpoint.setServiceEndpoint("http://logs1.blob.example.test");

        assertRefusedField("accessKey", () -> service.createConnection(1L, badName, null));
        assertRefusedField("secretKey", () -> service.createConnection(1L, dto("not a key!"), null));
        assertRefusedField("serviceEndpoint", () -> service.createConnection(1L, badEndpoint, null));
        verify(repository, never()).save(any());
    }

    private static void assertRefusedField(String field, ThrowingCallable call) {
        assertThatThrownBy(call)
                .isInstanceOfSatisfying(
                        InvalidConnectionFieldException.class,
                        e -> assertThat(e.getField()).isEqualTo(field));
    }

    @Test
    void needsASecretToBeCreatedAndKeepsTheStoredOneOnAnUpdate() {
        assertThatThrownBy(() -> service.createConnection(1L, dto(null), null))
                .isInstanceOf(ResponseStatusException.class);

        S3ConnectionEntity stored = stored();
        stored.setSecretKey("v2:kept");
        service.updateConnection(1L, CONNECTION_ID, dto(null), null);

        assertThat(stored.getSecretKey()).isEqualTo("v2:kept");
        assertThat(stored.getAccessKey()).isEqualTo("logs1");
    }

    private static S3ConnectionDto dto(String secret) {
        S3ConnectionDto dto = dto();
        dto.setSecretKey(secret);
        return dto;
    }

    @Test
    void setsCorsOnceForEveryContainer() {
        StorageGateway gateway = mock(StorageGateway.class);
        when(clientProvider.getStorageGateway(any(S3ConnectionEntity.class), any()))
                .thenReturn(gateway);
        when(s3Service.getBucketList(gateway)).thenReturn(List.of("a", "b"));
        when(corsService.setCors(gateway, "a", ORIGIN)).thenReturn(CorsOutcome.of("a", CorsStatus.CONFIGURED));
        S3ConnectionDto dto = dto();
        dto.setCorsAllowed(true);

        SavedConnection saved = service.createConnection(1L, dto, ORIGIN);

        assertThat(saved.corsOutcomes())
                .containsExactly(
                        CorsOutcome.of("a", CorsStatus.CONFIGURED), CorsOutcome.of("b", CorsStatus.CONFIGURED));
        verify(corsService, times(1)).setCors(any(), any(), any());
    }

    @Test
    void testsWithTheStoredSecretWhenTheFormSendsNone() {
        S3ConnectionEntity stored = stored();
        when(connectionSecrets.secretKeyOf(stored)).thenReturn(KEY);
        AzureStorageGateway gateway = mock(AzureStorageGateway.class);
        when(gateway.listBuckets()).thenReturn(List.of(new BucketInfo("logs", new Date())));
        when(clientProvider.azureGateway(any(AzureAccount.class))).thenReturn(gateway);
        when(corsService.checkCors(gateway, "logs")).thenReturn(CorsOutcome.of("logs", CorsStatus.CONFIGURED));
        S3ConnectionDto dto = dto(null);
        dto.setConnectionId(CONNECTION_ID);

        ConnectionTestResult result = service.checkS3Connection(1L, dto);

        assertThat(result.getBuckets()).hasSize(1);
        ArgumentCaptor<AzureAccount> tested = ArgumentCaptor.forClass(AzureAccount.class);
        verify(clientProvider).azureGateway(tested.capture());
        assertThat(tested.getValue()).isEqualTo(AzureAccount.of("logs1", null, KEY));
    }

    /** The token goes out whole on every request, so another address would be given it. */
    @Test
    void neverSendsTheStoredSecretToAnotherAddressOrAccount() {
        S3ConnectionEntity stored = stored();
        stored.setSecretKey("v2:kept");
        when(connectionSecrets.secretKeyOf(stored)).thenReturn("sig=x");
        S3ConnectionDto elsewhere = dto(null);
        elsewhere.setConnectionId(CONNECTION_ID);
        elsewhere.setServiceEndpoint("https://collector.example.test");
        S3ConnectionDto otherAccount = dto(null);
        otherAccount.setConnectionId(CONNECTION_ID);
        otherAccount.setAccessKey("logs2");
        otherAccount.setServiceEndpoint("https://logs1.blob.core.windows.net");

        for (S3ConnectionDto dto : List.of(elsewhere, otherAccount)) {
            assertRefusedField("secretKey", () -> service.checkS3Connection(1L, dto));
            dto.setSecretKey(null);
            assertRefusedField("secretKey", () -> service.updateConnection(1L, CONNECTION_ID, dto, null));
        }

        verify(clientProvider, never()).azureGateway(any(AzureAccount.class));
        verify(repository, never()).save(any());
        assertThat(stored.getServiceEndpoint()).isEqualTo("https://logs1.blob.core.windows.net");
    }

    @Test
    void anotherAddressIsSavedWithASecretOfItsOwn() {
        S3ConnectionEntity stored = stored();
        S3ConnectionDto dto = dto();
        dto.setServiceEndpoint("https://files.example.test");

        service.updateConnection(1L, CONNECTION_ID, dto, null);

        assertThat(stored.getServiceEndpoint()).isEqualTo("https://files.example.test");
        assertThat(encryptor.decrypt(stored.getSecretKey(), stored.getSalt())).isEqualTo(KEY);
    }

    @Test
    void createsAContainerWithNoRegionAndRefusesANameAzureWould() {
        S3ConnectionEntity stored = stored();
        StorageGateway gateway = mock(StorageGateway.class);
        when(clientProvider.getStorageGateway(eq(stored), any())).thenReturn(gateway);

        assertThat(service.createBucket(1L, CONNECTION_ID, new CreateBucketRequest("new-logs", "eu-west-1"), null)
                        .region())
                .isNull();

        verify(gateway).createBucket("new-logs", null);
        for (String name : List.of("new.logs", "new--logs")) {
            assertThatThrownBy(() -> service.createBucket(1L, CONNECTION_ID, new CreateBucketRequest(name, null), null))
                    .isInstanceOf(BucketCreationException.class);
        }
    }
}
