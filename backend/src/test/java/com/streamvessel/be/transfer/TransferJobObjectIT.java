package com.streamvessel.be.transfer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.integration.AbstractPostgresIT;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.StorageGateway;
import java.time.Instant;
import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.AdditionalAnswers;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.domain.PageRequest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Proves the two behaviours only a real Postgres can prove: {@code V021}'s unique constraint on
 * (job, source key) is what makes a retried object's row replace its predecessor rather than
 * violate it, and the {@code ON DELETE CASCADE} foreign key actually removes a job's object rows
 * when the job itself is deleted. Neither is exercised by the H2 unit tier, since that tier
 * generates its schema from the entity mappings, not {@code V021__transfer_job_objects.sql}.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("flyway-it")
class TransferJobObjectIT extends AbstractPostgresIT {

    @Autowired
    private TransferJobRepository jobRepository;

    @Autowired
    private TransferJobObjectRepository objectRepository;

    @Autowired
    private TransferJobObjectUploadRepository uploadRepository;

    @Autowired
    private TransferProperties properties;

    @Autowired
    private TransactionTemplate transactions;

    @MockitoBean
    private S3ConnectionService connections;

    @MockitoBean
    private S3ClientProvider clients;

    @MockitoBean
    private ObjectMover mover;

    private StorageGateway gateway;
    private TransferRunner runner;

    @BeforeEach
    void setUp() {
        jobRepository.deleteAll();
        gateway = mock(StorageGateway.class);
        when(connections.getConnection(any(), any())).thenReturn(new S3ConnectionEntity());
        when(clients.getStorageGateway(
                        any(S3ConnectionEntity.class), any(), any(S3ClientProvider.ClientTimeouts.class)))
                .thenReturn(gateway);
        when(gateway.permissionAt(any(), any())).thenReturn(SharePermission.FULL);
        when(mover.copy(any(), any(), anyBoolean(), any(), any(), any(), any())).thenReturn(false);
        runner = new TransferRunner(
                connections,
                clients,
                mover,
                jobRepository,
                objectRepository,
                uploadRepository,
                properties,
                transactions);
    }

    /**
     * Never sets an id: {@code TransferJob.id} is {@code @GeneratedValue}, so pre-assigning one before
     * the first {@code save} makes Spring Data see a non-new entity and issue {@code merge()} against
     * a row that does not exist yet, failing with {@code ObjectOptimisticLockingFailureException}
     * before a single assertion runs. Follow {@code TransferQueueIT#queued} instead.
     */
    private TransferJob queuedJob() {
        return queuedJob(TransferMode.COPY, null);
    }

    private TransferJob queuedJob(TransferMode mode, String sourceKeysJson) {
        TransferJob job = new TransferJob();
        job.setUserId(1L);
        job.setSourceConnectionId(UUID.randomUUID());
        job.setSourceBucket("src");
        job.setSourcePrefix("a/");
        job.setSourceKeys(sourceKeysJson);
        job.setDestinationConnectionId(UUID.randomUUID());
        job.setDestinationBucket("dst");
        job.setDestinationPrefix("b/");
        job.setMode(mode);
        job.setStatus(TransferStatus.RUNNING);
        // workerId must be set: recordProgress/recordTotals/finalizeIfOwned all match on
        // `workerId = :workerId`, and a null bind parameter never equals a null column in SQL - a
        // job left with no workerId would fail every fenced write with zero rows before a single
        // object could be moved.
        job.setWorkerId("worker-1");
        job.setCreatedAt(Instant.now());
        return jobRepository.save(job);
    }

    private void sourceHolds(S3ObjectBrief... objects) {
        when(gateway.listPage(eq("src"), eq("a/"), isNull(), anyInt(), isNull()))
                .thenReturn(new ObjectPage(List.of(objects), List.of(), null));
    }

    private static S3ObjectBrief object(String key, long size) {
        return S3ObjectBrief.builder()
                .bucket("src")
                .key(key)
                .size(size)
                .lastModified(new Date())
                .build();
    }

    @Test
    void aCopiedObjectPersistsARealRowUnderTheMigratedSchema() {
        TransferJob job = queuedJob();
        sourceHolds(object("a/one.txt", 10));

        runner.run(job);

        List<TransferJobObject> rows =
                objectRepository.findByJobId(job.getId(), PageRequest.of(0, 10)).getContent();
        assertThat(rows).hasSize(1);
        assertThat(rows.get(0).getSourceKey()).isEqualTo("a/one.txt");
        assertThat(rows.get(0).getDestinationKey()).isEqualTo("b/one.txt");
        assertThat(rows.get(0).getOutcome()).isEqualTo(TransferObjectOutcome.SUCCEEDED);
        assertThat(rows.get(0).getBytes()).isEqualTo(10);
    }

    /**
     * The retry skip only ever applies to a {@code SUCCEEDED} row, so a key that failed once
     * can still be reprocessed and genuinely rewritten on a later attempt — this is the only tier
     * where that second write actually meets the real unique constraint {@code V021} adds; H2's
     * auto-generated schema has no such constraint to violate.
     *
     * <p>Between the two runs this simulates exactly what the reaper does to a job it takes back:
     * raise {@code attempt} and put the row back to {@code RUNNING}.
     */
    @Test
    void aRetriedObjectThatFailedThenSucceedsReplacesItsFailedRowUnderTheRealUniqueConstraint() {
        TransferJob job = queuedJob();
        sourceHolds(object("a/one.txt", 10));
        when(mover.copy(any(), any(), anyBoolean(), any(), any(), any(), any()))
                .thenThrow(new IllegalStateException("denied"));

        runner.run(job);
        TransferJobObject afterFirstAttempt = objectRepository
                .findByJobId(job.getId(), PageRequest.of(0, 10))
                .getContent()
                .getFirst();
        assertThat(afterFirstAttempt.getOutcome()).isEqualTo(TransferObjectOutcome.FAILED);

        job.setStatus(TransferStatus.RUNNING);
        job.setAttempt(job.getAttempt() + 1);
        jobRepository.save(job);
        // doReturn, not when(...): mover.copy already carries the thenThrow stub above, and
        // re-stubbing it with when(...) would invoke that stub as part of Mockito's own bookkeeping,
        // throwing before this second run even starts.
        Mockito.doReturn(false).when(mover).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
        runner.run(job);

        List<TransferJobObject> rows =
                objectRepository.findByJobId(job.getId(), PageRequest.of(0, 10)).getContent();
        assertThat(rows).hasSize(1);
        assertThat(rows.getFirst().getOutcome()).isEqualTo(TransferObjectOutcome.SUCCEEDED);
        // A SUCCEEDED outcome alone is not enough: a second write that never happened, or one whose
        // constraint violation was swallowed as a bookkeeping failure, could also leave a single
        // stale row behind. A different row id is what says this one was genuinely rewritten.
        assertThat(rows.getFirst().getId()).isNotEqualTo(afterFirstAttempt.getId());
    }

    /**
     * The retry skip's other half, and the reason missing-key resolution can trust a
     * {@code SUCCEEDED} row at all: once a key succeeds, no later attempt of the same job ever
     * rewrites its row, proven against the real delete-then-insert this table's replace mechanism
     * uses - same id, same finished-at, not merely "a row still exists" (which would also pass if a
     * second write silently replaced it with an identical-looking one).
     */
    @Test
    void aRetriedObjectAlreadySucceededKeepsItsRowUntouchedRatherThanReplacingIt() {
        TransferJob job = queuedJob();
        sourceHolds(object("a/one.txt", 10));

        runner.run(job);
        TransferJobObject afterFirstAttempt = objectRepository
                .findByJobId(job.getId(), PageRequest.of(0, 10))
                .getContent()
                .getFirst();
        assertThat(afterFirstAttempt.getOutcome()).isEqualTo(TransferObjectOutcome.SUCCEEDED);

        job.setStatus(TransferStatus.RUNNING);
        job.setAttempt(job.getAttempt() + 1);
        jobRepository.save(job);
        runner.run(job);

        TransferJobObject afterRetry = objectRepository
                .findByJobId(job.getId(), PageRequest.of(0, 10))
                .getContent()
                .getFirst();
        assertThat(afterRetry.getId()).isEqualTo(afterFirstAttempt.getId());
        assertThat(afterRetry.getFinishedAt()).isEqualTo(afterFirstAttempt.getFinishedAt());
    }

    /**
     * Proves the rollback claim the unit tier cannot: its {@code TransactionTemplate} is a
     * pass-through, so {@code setRollbackOnly} is a no-op there. Here, a second worker takes the job
     * over the instant before this worker's own post-object flush lands, hijacked in exactly the way
     * {@code TransferQueueIT}'s racy tests simulate a reaper race against a real Postgres — proving
     * the delete-then-insert and the fenced write really do roll back together, object rows included,
     * rather than the row surviving a fence it failed.
     */
    @Test
    void anObjectRowNeverLandsWhenItsOwnFlushLosesTheOwnershipFence() {
        TransferJob job = queuedJob();
        sourceHolds(object("a/one.txt", 10), object("a/two.txt", 20));
        TransferJobRepository racy =
                Mockito.mock(TransferJobRepository.class, AdditionalAnswers.delegatesTo(jobRepository));
        Mockito.doAnswer(invocation -> {
                    TransferJob stolen = jobRepository.findById(job.getId()).orElseThrow();
                    stolen.setWorkerId("worker-2");
                    stolen.setAttempt(stolen.getAttempt() + 1);
                    jobRepository.save(stolen);
                    return jobRepository.recordProgress(
                            invocation.getArgument(0),
                            invocation.getArgument(1),
                            invocation.getArgument(2),
                            invocation.getArgument(3),
                            invocation.getArgument(4),
                            invocation.getArgument(5),
                            invocation.getArgument(6),
                            invocation.getArgument(7));
                })
                .when(racy)
                .recordProgress(any(), any(), anyInt(), anyLong(), anyLong(), anyLong(), anyLong(), any());
        TransferRunner hijacked = new TransferRunner(
                connections, clients, mover, racy, objectRepository, uploadRepository, properties, transactions);

        hijacked.run(job);

        assertThat(objectRepository
                        .findByJobId(job.getId(), PageRequest.of(0, 10))
                        .getContent())
                .isEmpty();
    }

    @Test
    void deletingAJobCascadesToItsObjectRows() {
        TransferJob job = queuedJob();
        sourceHolds(object("a/one.txt", 10));
        runner.run(job);
        assertThat(objectRepository
                        .findByJobId(job.getId(), PageRequest.of(0, 10))
                        .getContent())
                .hasSize(1);

        jobRepository.deleteById(job.getId());

        assertThat(objectRepository
                        .findByJobId(job.getId(), PageRequest.of(0, 10))
                        .getContent())
                .isEmpty();
    }

    /**
     * The missing-key ordering trap, proved against the real unique constraint rather than a mock: a MOVE
     * naming an explicit key deletes it as it copies it, so a retry's listing genuinely no longer
     * returns a key this job already moved. {@code TransferRunner} must read this job's own
     * {@code SUCCEEDED} row back before it ever seeds a missing-key record for that same key -
     * reading it after, or not at all, would let the batch flush's unconditional
     * delete-then-insert erase this exact row in the course of writing a FAILED one over it.
     */
    @Test
    void aRetriedMovesEarlierSucceededRowForAKeyNoLongerListedSurvivesRatherThanBeingErased() {
        TransferJob job = queuedJob(TransferMode.MOVE, "[\"a/one.txt\"]");
        sourceHolds(object("a/one.txt", 10));
        when(gateway.getObjectMetadata(eq("src"), eq("a/one.txt")))
                .thenReturn(
                        new ObjectMeta(Map.of("ETag", "\"e\"", "Last-Modified", new Date(1_000_000L)), Map.of(), null));

        runner.run(job);

        TransferJobObject afterFirstAttempt = objectRepository
                .findByJobId(job.getId(), PageRequest.of(0, 10))
                .getContent()
                .getFirst();
        assertThat(afterFirstAttempt.getOutcome()).isEqualTo(TransferObjectOutcome.SUCCEEDED);

        // The reaper requeuing this job after the delete already ran but before the job finalised -
        // the retry's own listing now genuinely returns nothing for this key, exactly as a real MOVE
        // that already deleted its source would.
        job.setStatus(TransferStatus.RUNNING);
        job.setAttempt(job.getAttempt() + 1);
        jobRepository.save(job);
        when(gateway.listPage(eq("src"), eq("a/"), isNull(), anyInt(), isNull()))
                .thenReturn(new ObjectPage(List.of(), List.of(), null));

        TransferJob finished = runner.run(job);

        List<TransferJobObject> rows =
                objectRepository.findByJobId(job.getId(), PageRequest.of(0, 10)).getContent();
        assertThat(rows).hasSize(1);
        assertThat(rows.getFirst().getId()).isEqualTo(afterFirstAttempt.getId());
        assertThat(rows.getFirst().getOutcome()).isEqualTo(TransferObjectOutcome.SUCCEEDED);
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
    }

    /**
     * {@code V023}'s unique constraint on (job, source key) is what lets a checkpoint's own
     * delete-then-insert ({@code TransferRunner.RunnerCheckpoint#writeCheckpoint}) replace a part
     * manifest as it grows rather than violate the constraint on the second write — the same shape
     * the finished-object table's constraint proves under {@code V021}, and unproven by H2's
     * entity-generated schema for the same reason. Driven through the real runner rather than by
     * calling the repository directly, so this exercises {@code writeCheckpoint} itself rather than
     * only the schema.
     */
    @Test
    void aCheckpointRowIsReplacedNotDuplicatedUnderTheRealUniqueConstraint() {
        TransferJob job = queuedJob();
        sourceHolds(object("a/big.bin", 100));
        ObjectAttributes attributes = new ObjectAttributes("text/plain", null, null, null, null, Map.of());
        // Three writes to the same (job, source key); failing keeps the row for inspection.
        when(mover.copy(any(), any(), anyBoolean(), any(), any(), any(), any())).thenAnswer(invocation -> {
            ObjectMover.MultipartCheckpoint checkpoint = invocation.getArgument(5);
            checkpoint.uploadStarted("u-1", 16L * 1024 * 1024, "\"e\"", attributes, List.of());
            checkpoint.partCompleted(new MultipartPart(1, "e1"));
            checkpoint.partCompleted(new MultipartPart(2, "e2"));
            throw new IllegalStateException("connection reset");
        });

        TransferJob finished = runner.run(job);

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        TransferJobObjectUpload stored = uploadRepository
                .findByJobIdAndSourceKey(job.getId(), "a/big.bin")
                .orElseThrow();
        assertThat(stored.getParts()).contains("\"partNumber\":1").contains("\"partNumber\":2");
    }

    private static TransferJobObjectUpload checkpointRow(UUID jobId, String uploadId, String parts) {
        TransferJobObjectUpload row = new TransferJobObjectUpload();
        row.setJobId(jobId);
        row.setSourceKey("a/big.bin");
        row.setDestinationKey("b/big.bin");
        row.setUploadId(uploadId);
        row.setPartSize(16L * 1024 * 1024);
        row.setExpectedEtag("\"e\"");
        // Not null in V023: production never writes a checkpoint without the attributes the upload
        // was opened with, since that is half of what decides a resume is safe.
        row.setAttributes("{}");
        row.setParts(parts);
        row.setUpdatedAt(Instant.now());
        return row;
    }

    @Test
    void deletingAJobCascadesToItsCheckpointRow() {
        TransferJob job = queuedJob();
        uploadRepository.save(checkpointRow(job.getId(), "u-1", "[]"));
        assertThat(uploadRepository.findByJobIdAndSourceKey(job.getId(), "a/big.bin"))
                .isPresent();

        jobRepository.deleteById(job.getId());

        assertThat(uploadRepository.findByJobIdAndSourceKey(job.getId(), "a/big.bin"))
                .isEmpty();
    }
}
