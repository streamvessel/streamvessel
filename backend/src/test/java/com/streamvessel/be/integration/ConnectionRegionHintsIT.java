package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.ConnectionRegionHints;
import com.streamvessel.be.service.storage.RegionHints;
import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The jsonb merges behind {@code region_hints}, against a real PostgreSQL: a learn keeps every
 * other bucket's region, many learns at once lose none, a learn made inside a read-only
 * transaction still commits, and saving the connection never writes the column back.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("flyway-it")
class ConnectionRegionHintsIT extends AbstractPostgresIT {

    @Autowired
    private S3ConnectionRepository repository;

    @Autowired
    private ConnectionRegionHints regionHints;

    @Autowired
    private TransactionTemplate transactionTemplate;

    private UUID connectionId;

    @BeforeEach
    void connection() {
        S3ConnectionEntity entity = new S3ConnectionEntity();
        entity.setUserId(1L);
        entity.setAccessKey("AK");
        entity.setSecretKey("SK");
        entity.setServiceEndpoint("https://storage.example.com");
        entity.setConnectionName("regions");
        connectionId = repository.saveAndFlush(entity).getId();
    }

    private RegionHints reloaded() {
        return regionHints.of(repository.findById(connectionId).orElseThrow());
    }

    @Test
    void learnsBucketsAndTheServiceRegionSideBySide() {
        RegionHints hints = regionHints.of(repository.findById(connectionId).orElseThrow());

        hints.learned(null, "eu-cz-1");
        hints.learned("photos", "eu-cz-1");
        hints.learned("logs", "eu-de-2");

        RegionHints stored = reloaded();
        assertThat(stored.regionFor("photos")).contains("eu-cz-1");
        assertThat(stored.regionFor("logs")).contains("eu-de-2");
        assertThat(stored.regionFor("unseen")).contains("eu-cz-1");
        assertThat(stored.knows("unseen")).isFalse();
    }

    @Test
    void concurrentLearnsForDifferentBucketsAreAllKept() {
        S3ConnectionEntity row = repository.findById(connectionId).orElseThrow();
        CompletableFuture.allOf(IntStream.range(0, 20)
                        .mapToObj(i -> CompletableFuture.runAsync(
                                () -> regionHints.of(row).learned("bucket-" + i, "eu-cz-1")))
                        .toArray(CompletableFuture[]::new))
                .join();

        RegionHints stored = reloaded();
        IntStream.range(0, 20)
                .forEach(i -> assertThat(stored.knows("bucket-" + i)).isTrue());
    }

    /** Listing runs in a read-only transaction, and PostgreSQL refuses an UPDATE inside one. */
    @Test
    void aLearnInsideAReadOnlyTransactionStillCommits() {
        transactionTemplate.setReadOnly(true);
        try {
            transactionTemplate.executeWithoutResult(status -> regionHints
                    .of(repository.findById(connectionId).orElseThrow())
                    .learned("photos", "eu-cz-1"));
        } finally {
            transactionTemplate.setReadOnly(false);
        }

        assertThat(reloaded().regionFor("photos")).contains("eu-cz-1");
    }

    @Test
    void savingTheConnectionDoesNotWriteBackAStaleCopy() {
        S3ConnectionEntity stale = repository.findById(connectionId).orElseThrow();
        regionHints.of(stale).learned("photos", "eu-cz-1");

        stale.setConnectionName("renamed");
        repository.saveAndFlush(stale);

        assertThat(reloaded().regionFor("photos")).contains("eu-cz-1");
    }

    @Test
    void aChosenRegionIsSavedBesideTheLearnedOnes() {
        regionHints.of(repository.findById(connectionId).orElseThrow()).learned("photos", "eu-de-2");
        S3ConnectionEntity row = repository.findById(connectionId).orElseThrow();

        row.setRegion("eu-cz-1");
        repository.saveAndFlush(row);

        S3ConnectionEntity stored = repository.findById(connectionId).orElseThrow();
        assertThat(stored.getRegion()).isEqualTo("eu-cz-1");
        assertThat(regionHints.of(stored).regionFor("photos")).contains("eu-de-2");
    }

    @Test
    void forgettingClearsEveryRegion() {
        regionHints.of(repository.findById(connectionId).orElseThrow()).learned("photos", "eu-cz-1");

        transactionTemplate.executeWithoutResult(status -> regionHints.forget(connectionId));

        assertThat(repository.findById(connectionId).orElseThrow().getRegionHints())
                .isNull();
    }

    /**
     * A connection save holds the row while its CORS pass may learn a region; a learn that waited
     * for the row would wait on its own request forever.
     */
    @Test
    void aLearnGivesUpOnARowAnotherTransactionHolds() {
        S3ConnectionEntity row = repository.findById(connectionId).orElseThrow();

        transactionTemplate.executeWithoutResult(status -> {
            regionHints.forget(connectionId); // an UPDATE: holds the row until this commits

            assertTimeoutPreemptively(
                    Duration.ofSeconds(10),
                    () -> CompletableFuture.runAsync(() -> regionHints.of(row).learned("photos", "eu-cz-1"))
                            .join());
        });

        assertThat(reloaded().knows("photos")).isFalse();
    }

    /**
     * A connection save holds the row, and a create has not committed it yet: a region learned
     * inside such a transaction is saved once it commits, without waiting on the row.
     */
    @Test
    void aLearnInsideAWriteTransactionIsSavedAfterItCommits() {
        long started = System.nanoTime();
        transactionTemplate.executeWithoutResult(status -> {
            regionHints.forget(connectionId); // holds the row, as the save's own UPDATE does
            regionHints.of(repository.findById(connectionId).orElseThrow()).learned("photos", "eu-cz-1");
            assertThat(reloadedOutside().knows("photos")).isFalse();
        });

        assertThat(Duration.ofNanos(System.nanoTime() - started)).isLessThan(Duration.ofMillis(900));
        assertThat(reloaded().regionFor("photos")).contains("eu-cz-1");
    }

    /** Read on another thread, outside the transaction that has not committed yet. */
    private RegionHints reloadedOutside() {
        return CompletableFuture.supplyAsync(this::reloaded).join();
    }

    /** A request still running on the old endpoint must not write its region onto the new account. */
    @Test
    void aRegionLearnedUnderTheOldEndpointIsNotKeptAfterItChanges() {
        S3ConnectionEntity before = repository.findById(connectionId).orElseThrow();
        S3ConnectionEntity changed = repository.findById(connectionId).orElseThrow();
        changed.setServiceEndpoint("https://s3.example.com");
        repository.saveAndFlush(changed);

        regionHints.of(before).learned("photos", "eu-cz-1");

        assertThat(reloaded().knows("photos")).isFalse();
    }
}
