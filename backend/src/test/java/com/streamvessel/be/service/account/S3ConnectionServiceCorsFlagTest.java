package com.streamvessel.be.service.account;

import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.ConnectionRegionHints;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.CorsOutcome;
import com.streamvessel.be.service.CorsService;
import com.streamvessel.be.service.CorsStatus;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.context.ApplicationEventPublisher;

/**
 * {@code corsAllowed} must reflect whether CORS actually took, not merely whether it was requested.
 * With per-bucket outcomes now available, a save whose CORS genuinely failed must downgrade the
 * persisted flag — otherwise a later {@code GET /connections} reports CORS-enabled when it isn't
 * (the same integrity contract as the no-origin case, extended to failed configuration).
 */
class S3ConnectionServiceCorsFlagTest {

    private static final String ORIGIN = HTTPS_APP_STREAMVESSEL_TEST;
    private static final String BUCKET = "b1";

    private final S3ConnectionRepository repository = mock(S3ConnectionRepository.class);
    private final S3Service s3Service = mock(S3Service.class);
    private final CorsService corsService = mock(CorsService.class);
    private final S3ClientProvider clientProvider = mock(S3ClientProvider.class);
    private final S3ConnectionService service = new S3ConnectionService(
            repository,
            s3Service,
            mock(EncryptorService.class),
            mock(ConnectionSecrets.class),
            corsService,
            clientProvider,
            mock(ConnectionRegionHints.class),
            mock(ApplicationEventPublisher.class));

    /** The buckets CORS is applied to now come from a live listing, which this stands in for. */
    private void connectionListsBuckets(String... buckets) {
        when(s3Service.getBucketList(any())).thenReturn(List.of(buckets));
    }

    private S3ConnectionDto corsRequestedDto() {
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setConnectionName("c");
        dto.setAccessKey("k");
        // A create without one is refused: the column stopped being NOT NULL for the connectors
        // that have no secret, so the service asks for it instead.
        dto.setSecretKey("s");
        dto.setServiceEndpoint("https://s3.example.com");
        dto.setCorsAllowed(true);
        return dto;
    }

    private S3ConnectionEntity createWithCorsOutcome(CorsOutcome outcome) {
        connectionListsBuckets(BUCKET);
        when(repository.save(any())).thenAnswer(inv -> inv.getArgument(0));
        when(clientProvider.getStorageGateway(any(), isNull())).thenReturn(mock(StorageGateway.class));
        when(corsService.setCors(any(), eq(BUCKET), eq(ORIGIN))).thenReturn(outcome);

        service.createConnection(1L, corsRequestedDto(), ORIGIN);

        ArgumentCaptor<S3ConnectionEntity> saved = ArgumentCaptor.forClass(S3ConnectionEntity.class);
        org.mockito.Mockito.verify(repository, org.mockito.Mockito.atLeastOnce())
                .save(saved.capture());
        return saved.getValue();
    }

    @Test
    void save_whenABucketCorsGenuinelyFails_persistsCorsAllowedFalse() {
        S3ConnectionEntity persisted = createWithCorsOutcome(CorsOutcome.failed(BUCKET, "AccessDenied"));

        assertThat(persisted.isCorsAllowed()).isFalse();
    }

    @Test
    void save_whenCorsIsConfigured_keepsCorsAllowedTrue() {
        S3ConnectionEntity persisted = createWithCorsOutcome(CorsOutcome.of(BUCKET, CorsStatus.CONFIGURED));

        assertThat(persisted.isCorsAllowed()).isTrue();
    }

    @Test
    void save_whenProviderHasNoCorsApi_keepsCorsAllowedTrue() {
        // NOT_SUPPORTED means the provider allows all origins by default — the browser can still
        // reach the bucket, so the connection is genuinely CORS-functional.
        S3ConnectionEntity persisted = createWithCorsOutcome(CorsOutcome.of(BUCKET, CorsStatus.NOT_SUPPORTED));

        assertThat(persisted.isCorsAllowed()).isTrue();
    }

    @Test
    void save_whenSomeBucketsSucceedButOneFails_persistsCorsAllowedFalse() {
        // The reconciliation hinges on allMatch over every bucket: a single genuinely-failed bucket
        // must downgrade the flag even when the others configured cleanly (the mixed path).
        when(repository.save(any())).thenAnswer(inv -> inv.getArgument(0));
        when(clientProvider.getStorageGateway(any(), isNull())).thenReturn(mock(StorageGateway.class));
        when(corsService.setCors(any(), eq("ok"), eq(ORIGIN))).thenReturn(CorsOutcome.of("ok", CorsStatus.CONFIGURED));
        when(corsService.setCors(any(), eq("bad"), eq(ORIGIN))).thenReturn(CorsOutcome.failed("bad", "AccessDenied"));

        S3ConnectionDto dto = corsRequestedDto();
        connectionListsBuckets("ok", "bad");
        service.createConnection(1L, dto, ORIGIN);

        ArgumentCaptor<S3ConnectionEntity> saved = ArgumentCaptor.forClass(S3ConnectionEntity.class);
        org.mockito.Mockito.verify(repository, org.mockito.Mockito.atLeastOnce())
                .save(saved.capture());
        assertThat(saved.getValue().isCorsAllowed()).isFalse();
    }
}
