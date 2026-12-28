package com.streamvessel.be.service.account;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.ConnectionRegionHints;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.CorsService;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;

/** A connection's learned regions describe one account: another endpoint or access key starts with none. */
class S3ConnectionServiceRegionHintsTest {

    private static final UUID ID = UUID.fromString("11111111-2222-3333-4444-555555555555");

    private final S3ConnectionRepository repository = mock(S3ConnectionRepository.class);
    private final S3ClientProvider clientProvider = mock(S3ClientProvider.class);
    private final ConnectionRegionHints regionHints = mock(ConnectionRegionHints.class);
    private final S3ConnectionService service = new S3ConnectionService(
            repository,
            mock(S3Service.class),
            mock(EncryptorService.class),
            mock(ConnectionSecrets.class),
            mock(CorsService.class),
            clientProvider,
            regionHints,
            mock(ApplicationEventPublisher.class));

    @BeforeEach
    void saveReturnsTheRow() {
        when(repository.save(any())).thenAnswer(inv -> inv.getArgument(0));
        when(clientProvider.endpointRefusal(any())).thenReturn(Optional.empty());
    }

    private static S3ConnectionEntity stored() {
        S3ConnectionEntity entity = new S3ConnectionEntity();
        entity.setId(ID);
        entity.setAccessKey("k");
        entity.setServiceEndpoint("https://s3api-eu-cz-1.runpod.io");
        return entity;
    }

    private static S3ConnectionDto edit(String endpoint, String accessKey) {
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setConnectionName("c");
        dto.setAccessKey(accessKey);
        dto.setServiceEndpoint(endpoint);
        return dto;
    }

    /** Even when the copy read no hints: a concurrent request may have learned one since. */
    @Test
    void anotherEndpointForgetsTheLearnedRegions() {
        service.saveConnection(edit("https://s3.example.com", "k"), null, stored());

        verify(regionHints).forget(ID);
    }

    @Test
    void anotherAccessKeyForgetsTheLearnedRegions() {
        service.saveConnection(edit("https://s3api-eu-cz-1.runpod.io", "other"), null, stored());

        verify(regionHints).forget(ID);
    }

    @Test
    void theSameAccountKeepsThem() {
        service.saveConnection(edit("https://s3api-eu-cz-1.runpod.io", "k"), null, stored());

        verify(regionHints, never()).forget(any());
    }

    @Test
    void aNewConnectionHasNothingToForget() {
        service.saveConnection(edit("https://s3.example.com", "k"), null, new S3ConnectionEntity());

        verify(regionHints, never()).forget(any());
    }
}
