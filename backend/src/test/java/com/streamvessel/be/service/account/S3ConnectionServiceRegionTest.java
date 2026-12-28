package com.streamvessel.be.service.account;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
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
import com.streamvessel.be.service.storage.RegionMismatch;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;

/** The signing region a user chose for a connection: stored as a plain region name, and probed with. */
class S3ConnectionServiceRegionTest {

    private static final UUID ID = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final String ENDPOINT = "https://s3api-eu-cz-1.runpod.io";

    private final S3ConnectionRepository repository = mock(S3ConnectionRepository.class);
    private final S3ClientProvider clientProvider = mock(S3ClientProvider.class);
    private final ConnectionSecrets connectionSecrets = mock(ConnectionSecrets.class);
    private final StorageGateway gateway = mock(StorageGateway.class);
    private final S3ConnectionService service = new S3ConnectionService(
            repository,
            mock(S3Service.class),
            mock(EncryptorService.class),
            connectionSecrets,
            mock(CorsService.class),
            clientProvider,
            mock(ConnectionRegionHints.class),
            mock(ApplicationEventPublisher.class));

    @BeforeEach
    void setUp() {
        when(repository.save(any())).thenAnswer(inv -> inv.getArgument(0));
        when(clientProvider.endpointRefusal(any())).thenReturn(Optional.empty());
        when(clientProvider.createGeneralGateway(any(), any(), any(), any(), any()))
                .thenReturn(gateway);
        when(gateway.listBuckets()).thenReturn(List.of());
    }

    private static S3ConnectionEntity stored(String region) {
        S3ConnectionEntity entity = new S3ConnectionEntity();
        entity.setId(ID);
        entity.setAccessKey("k");
        entity.setServiceEndpoint(ENDPOINT);
        entity.setRegion(region);
        return entity;
    }

    private static S3ConnectionDto dto(String region) {
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setConnectionName("c");
        dto.setAccessKey("k");
        dto.setSecretKey("s");
        dto.setServiceEndpoint(ENDPOINT);
        dto.setRegion(region);
        return dto;
    }

    @Test
    void aChosenRegionIsStoredTrimmed() {
        S3ConnectionEntity saved = service.saveConnection(dto(" eu-cz-1 "), null, new S3ConnectionEntity())
                .connection();

        assertThat(saved.getRegion()).isEqualTo("eu-cz-1");
    }

    @Test
    void aBlankRegionRemovesTheStoredOne() {
        S3ConnectionEntity saved =
                service.saveConnection(dto("  "), null, stored("eu-cz-1")).connection();

        assertThat(saved.getRegion()).isNull();
    }

    @Test
    void anOmittedRegionKeepsTheStoredOne() {
        S3ConnectionEntity saved =
                service.saveConnection(dto(null), null, stored("eu-cz-1")).connection();

        assertThat(saved.getRegion()).isEqualTo("eu-cz-1");
    }

    @Test
    void aRegionChangeIsAnOrdinaryUpdate() {
        S3ConnectionEntity saved =
                service.saveConnection(dto("eu-de-2"), null, stored("eu-cz-1")).connection();

        assertThat(saved.getRegion()).isEqualTo("eu-de-2");
    }

    /** It ends up in a signature and, on AWS, in the host the client dials. */
    @Test
    void aRegionThatIsNoPlainRegionNameIsA400OnTheRegionField() {
        for (String invalid : List.of("evil.example.com", "eu/cz", "-eu", "x".repeat(33))) {
            assertThatThrownBy(() -> service.saveConnection(dto(invalid), null, new S3ConnectionEntity()))
                    .isInstanceOfSatisfying(InvalidConnectionFieldException.class, e -> {
                        assertThat(e.getStatusCode().value()).isEqualTo(400);
                        assertThat(e.getField()).isEqualTo("region");
                        assertThat(e.getErrorCode()).isEqualTo("InvalidRegion");
                    });
        }
        verify(repository, never()).save(any());
    }

    @Test
    void aConnectionThatIsNotS3KeepsNoRegion() {
        S3ConnectionEntity github = new S3ConnectionEntity();
        github.setConnector(Connector.GITHUB);
        S3ConnectionDto body = dto("eu-cz-1");
        body.setAccount("octocat");

        S3ConnectionEntity saved = service.saveConnection(body, null, github).connection();

        assertThat(saved.getRegion()).isNull();
    }

    @Test
    void aReadReturnsTheChosenRegion() {
        assertThat(S3ConnectionDto.fromEntityToDto(stored("eu-cz-1")).getRegion())
                .isEqualTo("eu-cz-1");
    }

    @Test
    void theConnectionTestProbesWithTheRegionInTheRequest() {
        service.checkS3Connection(1L, dto("eu-cz-1"));

        verify(clientProvider).createGeneralGateway("k", "s", ENDPOINT, "eu-cz-1", null);
    }

    @Test
    void theConnectionTestOfASavedConnectionProbesWithTheStoredRegionWhenTheRequestOmitsIt() {
        when(repository.findByIdAndUserId(ID, 1L)).thenReturn(Optional.of(stored("eu-cz-1")));
        S3ConnectionDto body = dto(null);
        body.setConnectionId(ID);
        body.setNewSecretKey(true);

        service.checkS3Connection(1L, body);

        verify(clientProvider).createGeneralGateway("k", "s", ENDPOINT, "eu-cz-1", null);
    }

    @Test
    void theConnectionTestProbesWithNoRegionWhenTheRequestClearsIt() {
        when(repository.findByIdAndUserId(ID, 1L)).thenReturn(Optional.of(stored("eu-cz-1")));
        S3ConnectionDto body = dto("");
        body.setConnectionId(ID);
        body.setNewSecretKey(true);

        service.checkS3Connection(1L, body);

        verify(clientProvider).createGeneralGateway("k", "s", ENDPOINT, null, null);
    }

    @Test
    void theConnectionTestRefusesARegionThatIsNoPlainRegionName() {
        assertThatThrownBy(() -> service.checkS3Connection(1L, dto("evil.example.com")))
                .isInstanceOfSatisfying(
                        InvalidConnectionFieldException.class,
                        e -> assertThat(e.getField()).isEqualTo("region"));
        verify(clientProvider, never()).createGeneralGateway(any(), any(), any(), any(), any());
    }

    @Test
    void anAwsRegionThatDoesNotExistIsA400OnTheRegionFieldAtSaveAndTest() {
        when(clientProvider.isAwsEndpoint(any())).thenReturn(true);
        assertThatThrownBy(() -> service.saveConnection(dto("foo-bar-1"), null, new S3ConnectionEntity()))
                .isInstanceOfSatisfying(InvalidConnectionFieldException.class, e -> {
                    assertThat(e.getField()).isEqualTo("region");
                    assertThat(e.getErrorCode()).isEqualTo("UnknownRegion");
                });
        assertThatThrownBy(() -> service.checkS3Connection(1L, dto("foo-bar-1")))
                .isInstanceOfSatisfying(
                        InvalidConnectionFieldException.class,
                        e -> assertThat(e.getErrorCode()).isEqualTo("UnknownRegion"));
        verify(repository, never()).save(any());
        verify(clientProvider, never()).createGeneralGateway(any(), any(), any(), any(), any());
    }

    /** Switching to AWS without resending the region keeps the stored one, so that is what is checked. */
    @Test
    void aStoredRegionAwsDoesNotHaveIsRefusedWhenTheEndpointMovesToAws() {
        when(clientProvider.isAwsEndpoint(any())).thenReturn(true);
        assertThatThrownBy(() -> service.saveConnection(dto(null), null, stored("eu-cz-1")))
                .isInstanceOfSatisfying(
                        InvalidConnectionFieldException.class,
                        e -> assertThat(e.getErrorCode()).isEqualTo("UnknownRegion"));
    }

    @Test
    void anAwsRegionThatExistsIsStored() {
        when(clientProvider.isAwsEndpoint(any())).thenReturn(true);
        S3ConnectionEntity saved = service.saveConnection(dto("eu-west-2"), null, new S3ConnectionEntity())
                .connection();
        assertThat(saved.getRegion()).isEqualTo("eu-west-2");
    }

    @Test
    void aGovCloudRegionIsAnAwsRegion() {
        when(clientProvider.isAwsEndpoint(any())).thenReturn(true);
        S3ConnectionEntity saved = service.saveConnection(dto("us-gov-west-1"), null, new S3ConnectionEntity())
                .connection();
        assertThat(saved.getRegion()).isEqualTo("us-gov-west-1");
    }

    @Test
    void theConnectionTestPassesARefusedChosenRegionOnRatherThanCallingTheKeysDenied() {
        StorageException refused = StorageException.service(
                "AccessDenied",
                401,
                "region 'us-east-1' is wrong; expecting 'eu-cz-1'",
                null,
                new RegionMismatch("us-east-1", "eu-cz-1"));
        when(gateway.listBuckets()).thenThrow(refused);
        assertThatThrownBy(() -> service.checkS3Connection(1L, dto("us-east-1")))
                .isSameAs(refused);
    }
}
