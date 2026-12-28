package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;

import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.storage.RegionHints;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.PlatformTransactionManager;

class ConnectionRegionHintsTest {

    private static final UUID ID = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final String ENDPOINT = "https://s3api-eu-cz-1.runpod.io";
    private static final String KEY = "AK";

    private final S3ConnectionRepository repository = mock(S3ConnectionRepository.class);
    private final ConnectionRegionHints regionHints =
            new ConnectionRegionHints(repository, mock(PlatformTransactionManager.class));

    private static S3ConnectionEntity connection(String hints) {
        S3ConnectionEntity entity = new S3ConnectionEntity();
        entity.setId(ID);
        entity.setServiceEndpoint(ENDPOINT);
        entity.setAccessKey(KEY);
        entity.setRegionHints(hints);
        return entity;
    }

    @Test
    void aBucketsOwnRegionWinsOverTheServiceRegion() {
        RegionHints hints =
                regionHints.of(connection("{\"service\": \"eu-cz-1\", \"buckets\": {\"logs\": \"eu-de-2\"}}"));

        assertThat(hints.regionFor("logs")).contains("eu-de-2");
        assertThat(hints.regionFor("photos")).contains("eu-cz-1");
        assertThat(hints.regionFor(null)).contains("eu-cz-1");
        assertThat(hints.knows("photos")).isFalse();
    }

    @Test
    void aRegionAlreadyKnownIsNotWrittenAgain() {
        RegionHints hints = regionHints.of(connection("{\"buckets\": {\"logs\": \"eu-de-2\"}}"));

        hints.learned("logs", "eu-de-2");
        hints.learned("logs", "eu-cz-1");
        hints.learned(null, "eu-cz-1");

        verify(repository).learnBucketRegion(ID, ENDPOINT, KEY, "logs", "eu-cz-1");
        verify(repository).learnServiceRegion(ID, ENDPOINT, KEY, "eu-cz-1");
        verify(repository, org.mockito.Mockito.times(2)).boundLockWait();
        verifyNoMoreInteractions(repository);
    }

    /** A hint only saves a round trip, so a write that fails must not fail the call that learned it. */
    @Test
    void aFailedWriteIsSwallowed() {
        org.mockito.Mockito.when(repository.learnBucketRegion(ID, ENDPOINT, KEY, "logs", "eu-cz-1"))
                .thenThrow(new IllegalStateException("database gone"));

        regionHints.of(connection(null)).learned("logs", "eu-cz-1");
    }

    @Test
    void unreadableHintsAreTreatedAsNone() {
        assertThat(regionHints.of(connection("not json")).regionFor("logs")).isEmpty();
        assertThat(regionHints.of(connection("{\"buckets\": {\"logs\": 7}}")).knows("logs"))
                .isFalse();
    }

    @Test
    void anUnsavedConnectionKeepsItsHintsInMemory() {
        S3ConnectionEntity unsaved = new S3ConnectionEntity();

        regionHints.of(unsaved).learned("logs", "eu-cz-1");

        verifyNoInteractions(repository);
    }
}
