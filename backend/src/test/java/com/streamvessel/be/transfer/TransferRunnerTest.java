package com.streamvessel.be.transfer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.atMost;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import java.io.ByteArrayInputStream;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.mockito.Mockito;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.TransactionCallback;
import org.springframework.transaction.support.TransactionTemplate;
import software.amazon.awssdk.core.exception.ApiCallTimeoutException;

class TransferRunnerTest {

    private static final UUID SOURCE_CONNECTION = UUID.randomUUID();
    private static final UUID DESTINATION_CONNECTION = UUID.randomUUID();

    /** One fixed instant, reused as both the before and after read in every test that does not
     *  care about last-modified specifically - the same instance always equals itself. */
    private static final Date UNCHANGED_LAST_MODIFIED = new Date();

    private S3ConnectionService connections;
    private S3ClientProvider clients;
    private ObjectMover mover;
    private TransferJobRepository repository;
    private TransferJobObjectRepository objects;
    private TransferJobObjectUploadRepository uploads;
    private StorageGateway gateway;
    private TransferProperties properties;
    private TransactionTemplate transactions;
    private TransferRunner runner;

    /** {@code TransferRunner} reuses and clears the same list between flushes, so a plain
     *  {@code ArgumentCaptor} would only ever see it empty by the time a test inspects it; this
     *  copies each {@code saveAll} call's contents out at call time instead. */
    private List<TransferJobObject> savedRecords;

    /** Each {@code saveAll} call's own batch size, in call order — {@code savedRecords} alone
     *  flattens every flush together and cannot show whether any single batch stayed under the cap. */
    private List<Integer> savedBatchSizes;

    @BeforeEach
    void setUp() {
        connections = mock(S3ConnectionService.class);
        clients = mock(S3ClientProvider.class);
        mover = mock(ObjectMover.class);
        repository = mock(TransferJobRepository.class);
        objects = mock(TransferJobObjectRepository.class);
        uploads = mock(TransferJobObjectUploadRepository.class);
        gateway = mock(StorageGateway.class);
        properties = new TransferProperties();
        transactions = passthroughTransactionTemplate();
        savedRecords = new ArrayList<>();
        savedBatchSizes = new ArrayList<>();
        when(objects.saveAll(any())).thenAnswer(invocation -> {
            List<TransferJobObject> batch = invocation.getArgument(0);
            savedBatchSizes.add(batch.size());
            savedRecords.addAll(new ArrayList<>(batch));
            return batch;
        });

        when(connections.getConnection(eq(7L), any())).thenReturn(new S3ConnectionEntity());
        when(clients.getStorageGateway(
                        any(S3ConnectionEntity.class), any(), any(S3ClientProvider.ClientTimeouts.class)))
                .thenReturn(gateway);
        when(mover.copy(any(), any(), anyBoolean(), any(), any(), any(), any())).thenReturn(false);
        when(repository.save(any())).thenAnswer(call -> call.getArgument(0));
        when(repository.findStatusById(any())).thenReturn(Optional.of(TransferStatus.RUNNING));
        when(repository.findOwnershipById(any()))
                .thenReturn(Optional.of(new JobOwnership(TransferStatus.RUNNING, null, 0)));
        when(repository.finalizeIfOwned(
                        any(), any(), anyInt(), any(), any(), anyLong(), anyLong(), anyLong(), anyLong(), any(), any()))
                .thenReturn(1);
        when(repository.recordProgress(any(), any(), anyInt(), anyLong(), anyLong(), anyLong(), anyLong(), any()))
                .thenReturn(1);
        when(repository.recordTotals(any(), any(), anyInt(), anyLong(), anyLong(), any()))
                .thenReturn(1);
        when(gateway.permissionAt(any(), any())).thenReturn(SharePermission.FULL);
        when(gateway.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(
                        Map.of("ETag", "\"unchanged\"", "Last-Modified", UNCHANGED_LAST_MODIFIED), Map.of(), null));

        runner =
                new TransferRunner(connections, clients, mover, repository, objects, uploads, properties, transactions);
    }

    /**
     * A real {@link TransactionTemplate} needs a real transaction manager; this just runs the
     * callback directly, which is enough to unit-test what gets written and in what order. Rollback
     * behaviour on a fenced write returning zero rows is a real-database guarantee, verified against
     * Postgres at the IT tier instead.
     */
    private static TransactionTemplate passthroughTransactionTemplate() {
        TransactionTemplate template = mock(TransactionTemplate.class);
        TransactionStatus status = mock(TransactionStatus.class);
        when(template.execute(any())).thenAnswer(invocation -> {
            TransactionCallback<?> callback = invocation.getArgument(0);
            return callback.doInTransaction(status);
        });
        return template;
    }

    private TransferJob job(TransferMode mode) {
        TransferJob job = new TransferJob();
        job.setId(UUID.randomUUID());
        job.setUserId(7L);
        job.setSourceConnectionId(SOURCE_CONNECTION);
        job.setSourceBucket("src");
        job.setSourcePrefix("a/");
        job.setDestinationConnectionId(DESTINATION_CONNECTION);
        job.setDestinationBucket("dst");
        job.setDestinationPrefix("b/");
        job.setMode(mode);
        job.setStatus(TransferStatus.RUNNING);
        return job;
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
    void everyObjectUnderThePrefixIsCopiedAndCounted() {
        sourceHolds(object("a/one.txt", 10), object("a/nested/two.txt", 20));

        TransferJob finished = runner.run(job(TransferMode.COPY));

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
        assertThat(finished.getObjectsTotal()).isEqualTo(2);
        assertThat(finished.getObjectsDone()).isEqualTo(2);
        assertThat(finished.getBytesDone()).isEqualTo(30);
        assertThat(finished.getServerSideBytes()).isEqualTo(0);
        assertThat(finished.getFinishedAt()).isNotNull();
    }

    @Test
    void theDestinationKeyReplacesTheSourcePrefixRatherThanAppendingToIt() {
        sourceHolds(object("a/nested/two.txt", 20));

        runner.run(job(TransferMode.COPY));

        verify(mover)
                .copy(
                        any(),
                        any(),
                        anyBoolean(),
                        eq(new ObjectCopy("src", "a/nested/two.txt", 20, "dst", "b/nested/two.txt")),
                        any(),
                        any(),
                        any());
    }

    @Test
    void serverSideBytesAreCountedOnlyWhenTheProviderDidTheWork() {
        sourceHolds(object("a/one.txt", 10));
        when(mover.copy(any(), any(), anyBoolean(), any(), any(), any(), any())).thenReturn(true);

        assertThat(runner.run(job(TransferMode.COPY)).getServerSideBytes()).isEqualTo(10);
    }

    @Test
    void moveDeletesEachSourceObjectOnlyAfterItsWriteSucceeded() {
        sourceHolds(object("a/one.txt", 10));

        runner.run(job(TransferMode.MOVE));

        verify(gateway).deleteObject("src", "a/one.txt");
    }

    @Test
    void moveLeavesTheSourceAloneWhenTheWriteFailed() {
        sourceHolds(object("a/one.txt", 10));
        when(mover.copy(any(), any(), anyBoolean(), any(), any(), any(), any()))
                .thenThrow(new IllegalStateException("denied"));

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(finished.getObjectsFailed()).isEqualTo(1);
        verify(gateway, never()).deleteObject(any(), any());
    }

    @Test
    void moveIsRefusedUpFrontWhenTheScopeCannotDeleteTheSource() {
        sourceHolds(object("a/one.txt", 10));
        when(gateway.permissionAt("src", "a/")).thenReturn(SharePermission.WRITE);

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(finished.getErrorText()).contains("delete");
        verify(mover, never()).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
    }

    @Test
    void someObjectsFailingIsPartialRatherThanFailed() {
        sourceHolds(object("a/one.txt", 10), object("a/two.txt", 20));
        when(mover.copy(any(), any(), anyBoolean(), any(), any(), any(), any()))
                .thenThrow(new IllegalStateException("denied"))
                .thenReturn(false);

        TransferJob finished = runner.run(job(TransferMode.COPY));

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.PARTIAL);
        assertThat(finished.getObjectsDone()).isEqualTo(1);
        assertThat(finished.getObjectsFailed()).isEqualTo(1);
        assertThat(finished.getErrorText()).contains("denied");
    }

    @Test
    void whenMultipleObjectsFailTheFirstErrorMessageIsKept() {
        sourceHolds(object("a/one.txt", 10), object("a/two.txt", 20));
        when(mover.copy(any(), any(), anyBoolean(), any(), any(), any(), any()))
                .thenThrow(new IllegalStateException("first failure"))
                .thenThrow(new IllegalStateException("second failure"));

        TransferJob finished = runner.run(job(TransferMode.COPY));

        assertThat(finished.getErrorText()).isEqualTo("first failure");
    }

    @Test
    void oneGatewayServesBothEndsWhenTheConnectionIsTheSame() {
        TransferJob sameConnection = job(TransferMode.COPY);
        sameConnection.setDestinationConnectionId(SOURCE_CONNECTION);
        sourceHolds(object("a/one.txt", 10));

        runner.run(sameConnection);

        verify(mover).copy(any(), any(), eq(true), any(), any(), any(), any());
    }

    @Test
    void aCancelledJobStopsBeforeTheNextObject() {
        TransferJob job = job(TransferMode.COPY);
        sourceHolds(object("a/one.txt", 10), object("a/two.txt", 20));
        when(repository.findOwnershipById(job.getId()))
                .thenReturn(Optional.of(new JobOwnership(TransferStatus.CANCELLING, null, 0)));

        TransferJob finished = runner.run(job);

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.CANCELLED);
        assertThat(finished.getObjectsDone()).isEqualTo(0);
        verify(mover, never()).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
    }

    @Test
    void theObjectLoopHeartbeatFiresOnElapsedTimeEvenWithoutAnyMultipartCallback() {
        properties.setHeartbeatTimeout(Duration.ofMillis(40));
        runner =
                new TransferRunner(connections, clients, mover, repository, objects, uploads, properties, transactions);
        S3ObjectBrief[] objects = IntStream.rangeClosed(1, 5)
                .mapToObj(i -> object("a/file" + i + ".txt", 1))
                .toArray(S3ObjectBrief[]::new);
        sourceHolds(objects);
        // Each call simulates a slow single-call server-side copy: no per-part callback ever fires,
        // so only a heartbeat check between objects (not the multipart one) can explain a flush.
        when(mover.copy(any(), any(), anyBoolean(), any(), any(), any(), any())).thenAnswer(invocation -> {
            Thread.sleep(15);
            return true;
        });

        runner.run(job(TransferMode.COPY));

        // 5 objects' worth of moveOne's own unconditional flush, plus 1 the gate must add itself.
        verify(repository, Mockito.atLeast(6))
                .recordProgress(any(), any(), anyInt(), anyLong(), anyLong(), anyLong(), anyLong(), any());
    }

    /**
     * The gateway this worker builds must carry its own, heartbeat-derived {@code ClientTimeouts}
     * — never {@code S3ClientProvider.ClientTimeouts.API}, which would fail an ordinary
     * multipart part or a large {@code copyObject} outright. Both source and destination gateways
     * are checked: {@code job()} names two distinct connections, so {@code run} builds both.
     */
    @Test
    void theWorkerBuildsItsGatewaysWithTimeoutsDerivedFromTheHeartbeatTimeout() {
        properties.setHeartbeatTimeout(Duration.ofMinutes(8));
        sourceHolds(object("a/one.txt", 10));

        runner.run(job(TransferMode.COPY));

        ArgumentCaptor<S3ClientProvider.ClientTimeouts> captor =
                ArgumentCaptor.forClass(S3ClientProvider.ClientTimeouts.class);
        verify(clients, atLeastOnce()).getStorageGateway(any(S3ConnectionEntity.class), any(), captor.capture());
        S3ClientProvider.ClientTimeouts expected =
                new S3ClientProvider.ClientTimeouts(properties.apiCallTimeout(), properties.apiCallAttemptTimeout());
        assertThat(captor.getAllValues())
                .allSatisfy(actual -> assertThat(actual).isEqualTo(expected));
        assertThat(expected).isNotEqualTo(S3ClientProvider.ClientTimeouts.API);
    }

    @Test
    void theCancelCheckHappensFarLessOftenThanOnceAnObject() {
        int total = 2000;
        S3ObjectBrief[] objects = IntStream.range(0, total)
                .mapToObj(i -> object("a/file" + i + ".txt", 1))
                .toArray(S3ObjectBrief[]::new);
        sourceHolds(objects);

        TransferJob finished = runner.run(job(TransferMode.COPY));

        assertThat(finished.getObjectsDone()).isEqualTo(total);
        verify(repository, atMost(10)).findOwnershipById(any());
    }

    /**
     * Every completed part checkpoints itself, fenced the same way a batch flush is fenced
     * — never gated by a time or count threshold the way the object loop's own progress flush is.
     * Five parts is far fewer than the old count-based throttle's 25 would ever have fired on, and
     * nothing here waits for {@code heartbeatTimeout} to elapse either.
     */
    @Test
    void everyCompletedPartIsItsOwnFencedCheckpointWrite() {
        sourceHolds(object("a/huge.bin", 1));
        ObjectAttributes attributes = new ObjectAttributes("text/plain", null, null, null, null, Map.of());
        when(mover.copy(any(), any(), anyBoolean(), any(), any(), any(), any())).thenAnswer(invocation -> {
            ObjectMover.MultipartCheckpoint checkpoint = invocation.getArgument(5);
            checkpoint.uploadStarted("u-1", 5L * 1024 * 1024, "\"etag\"", attributes, List.of());
            for (int i = 1; i <= 5; i++) {
                checkpoint.partCompleted(new MultipartPart(i, "etag-" + i));
            }
            return false;
        });

        runner.run(job(TransferMode.COPY));

        // One write from moveOne's own unconditional pre-copy flush, one from uploadStarted, one
        // from each of the five parts, plus one more from the object loop's own heartbeat gate - a
        // fresh TimeGate is due immediately, and the first part completion is the first thing that
        // checks it.
        verify(repository, times(8))
                .recordProgress(any(), any(), anyInt(), anyLong(), anyLong(), anyLong(), anyLong(), any());
        // Not just that a write happened on every part - that the manifest it wrote actually grew
        // with them. A save that always persisted an empty list would pass every assertion above.
        ArgumentCaptor<TransferJobObjectUpload> savedCheckpoints =
                ArgumentCaptor.forClass(TransferJobObjectUpload.class);
        verify(uploads, atLeastOnce()).save(savedCheckpoints.capture());
        TransferJobObjectUpload lastSaved = savedCheckpoints
                .getAllValues()
                .get(savedCheckpoints.getAllValues().size() - 1);
        assertThat(lastSaved.getParts()).contains("\"partNumber\":1").contains("\"partNumber\":5");
    }

    @Test
    void theInitialTotalsWriteIsATargetedUpdateNotAWholeRowSave() {
        sourceHolds(object("a/one.txt", 10), object("a/nested/two.txt", 20));
        TransferJob job = job(TransferMode.COPY);

        runner.run(job);

        // A whole-row save after enumeration would carry the runner's stale in-memory RUNNING back
        // over a CANCELLING set by the control plane while enumeration (a full paginated listing,
        // possibly minutes long) was still running.
        verify(repository).recordTotals(eq(job.getId()), isNull(), eq(0), eq(2L), eq(30L), any());
        verify(repository, never()).save(any());
    }

    @Test
    void aWorkerThatLostOwnershipWritingTotalsStopsBeforeMovingAnything() {
        sourceHolds(object("a/one.txt", 10), object("a/two.txt", 20));
        // Zero rows: the reaper reassigned this job to a second worker while enumeration - the
        // longest thing a worker does before any fencing applies - was still running.
        when(repository.recordTotals(any(), any(), anyInt(), anyLong(), anyLong(), any()))
                .thenReturn(0);

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        verify(mover, never()).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
        verify(gateway, never()).deleteObject(any(), any());
        verify(repository, never())
                .finalizeIfOwned(
                        any(), any(), anyInt(), any(), any(), anyLong(), anyLong(), anyLong(), anyLong(), any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.RUNNING);
    }

    @Test
    void aWorkerThatLosesOwnershipMidEnumerationStopsPagingImmediately() {
        when(gateway.listPage(eq("src"), eq("a/"), isNull(), anyInt(), isNull()))
                .thenReturn(new ObjectPage(List.of(object("a/one.txt", 10)), List.of(), "next-token"));
        when(gateway.listPage(eq("src"), eq("a/"), isNull(), anyInt(), eq("next-token")))
                .thenReturn(new ObjectPage(List.of(object("a/two.txt", 20)), List.of(), null));
        // Zero rows on the heartbeat fired at the first page boundary: the reaper reassigned this
        // job while a large or throttled prefix was still being paged - every attempt restarts the
        // listing from the first page, so without this check a lost worker would requeue forever
        // without ever reaching a single object.
        when(repository.recordTotals(any(), any(), anyInt(), anyLong(), anyLong(), any()))
                .thenReturn(0);

        TransferJob finished = runner.run(job(TransferMode.COPY));

        verify(gateway, times(1)).listPage(any(), any(), any(), anyInt(), any());
        verify(mover, never()).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
        verify(repository, never())
                .finalizeIfOwned(
                        any(), any(), anyInt(), any(), any(), anyLong(), anyLong(), anyLong(), anyLong(), any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.RUNNING);
    }

    @Test
    void aCancelDuringEnumerationStopsPagingImmediatelyAndFinalisesAsCancelled() {
        when(gateway.listPage(eq("src"), eq("a/"), isNull(), anyInt(), isNull()))
                .thenReturn(new ObjectPage(List.of(object("a/one.txt", 10)), List.of(), "next-token"));
        when(gateway.listPage(eq("src"), eq("a/"), isNull(), anyInt(), eq("next-token")))
                .thenReturn(new ObjectPage(List.of(object("a/two.txt", 20)), List.of(), null));
        // The heartbeat write refreshing heartbeatAt at this same page boundary is exactly what
        // would otherwise stop the reaper from ever settling this job - a cancel must be noticed
        // here directly, not left to a reaper that this very write keeps looking healthy to.
        when(repository.findOwnershipById(any()))
                .thenReturn(Optional.of(new JobOwnership(TransferStatus.CANCELLING, null, 0)));

        TransferJob finished = runner.run(job(TransferMode.COPY));

        verify(gateway, times(1)).listPage(any(), any(), any(), anyInt(), any());
        verify(mover, never()).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.CANCELLED);
    }

    @Test
    void aRetriedJobResetsCountersAndErrorFromTheGivenAttempt() {
        TransferJob retried = job(TransferMode.COPY);
        retried.setAttempt(1);
        retried.setObjectsDone(7);
        retried.setObjectsFailed(3);
        retried.setBytesDone(999);
        retried.setServerSideBytes(500);
        retried.setErrorText("attempt 0 blew up");
        sourceHolds(object("a/one.txt", 10));
        when(repository.findOwnershipById(retried.getId()))
                .thenReturn(Optional.of(new JobOwnership(TransferStatus.RUNNING, null, 1)));

        TransferJob finished = runner.run(retried);

        // Every attempt re-enumerates and recounts from scratch; carrying an earlier attempt's
        // counters or error text forward makes a fully-successful retry report PARTIAL with a stale
        // message, and double-counts bytes an earlier partial attempt already recorded.
        assertThat(finished.getObjectsDone()).isEqualTo(1);
        assertThat(finished.getObjectsFailed()).isEqualTo(0);
        assertThat(finished.getBytesDone()).isEqualTo(10);
        assertThat(finished.getServerSideBytes()).isEqualTo(0);
        assertThat(finished.getErrorText()).isNull();
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
    }

    @Test
    void finaliseIsGuardedByTheWorkerAndAttemptThatClaimedTheJob() {
        sourceHolds(object("a/one.txt", 10));
        TransferJob job = job(TransferMode.COPY);
        job.setWorkerId("worker-1");
        job.setAttempt(0);
        when(repository.findOwnershipById(job.getId()))
                .thenReturn(Optional.of(new JobOwnership(TransferStatus.RUNNING, "worker-1", 0)));

        runner.run(job);

        verify(repository)
                .finalizeIfOwned(
                        eq(job.getId()),
                        eq("worker-1"),
                        eq(0),
                        eq(TransferStatus.SUCCEEDED),
                        isNull(),
                        eq(1L),
                        eq(0L),
                        eq(10L),
                        eq(0L),
                        any(),
                        any());
    }

    @Test
    void aFinaliseThatLostOwnershipDoesNotThrowOrFallBackToSave() {
        sourceHolds(object("a/one.txt", 10));
        // Zero rows affected: the reaper requeued this job and a second worker has already claimed
        // it, so workerId/attempt on the row no longer match what this worker started with.
        when(repository.finalizeIfOwned(
                        any(), any(), anyInt(), any(), any(), anyLong(), anyLong(), anyLong(), anyLong(), any(), any()))
                .thenReturn(0);

        TransferJob finished = runner.run(job(TransferMode.COPY));

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
        verify(repository, never()).save(any());
        verify(repository, never())
                .finalizeCancelledIfOwned(
                        any(), any(), anyInt(), any(), anyLong(), anyLong(), anyLong(), anyLong(), any(), any());
    }

    @Test
    void aFinaliseThatFindsTheRowNoLongerRunningHonoursACancellationInstead() {
        sourceHolds(object("a/one.txt", 10));
        TransferJob job = job(TransferMode.COPY);
        job.setWorkerId("worker-1");
        job.setAttempt(0);
        when(repository.findOwnershipById(job.getId()))
                .thenReturn(Optional.of(new JobOwnership(TransferStatus.RUNNING, "worker-1", 0)));
        // finalizeIfOwned's own predicate now requires RUNNING; zero rows means either this worker
        // lost the job entirely, or - as here - a cancel landed after this worker's last check. The
        // status re-read is what tells the two apart. This is handleUnownedFinalise's own re-read,
        // not the per-object ownership check above - it stays on findStatusById by design.
        when(repository.finalizeIfOwned(
                        any(), any(), anyInt(), any(), any(), anyLong(), anyLong(), anyLong(), anyLong(), any(), any()))
                .thenReturn(0);
        when(repository.findStatusById(job.getId())).thenReturn(Optional.of(TransferStatus.CANCELLING));
        when(repository.finalizeCancelledIfOwned(
                        any(), any(), anyInt(), any(), anyLong(), anyLong(), anyLong(), anyLong(), any(), any()))
                .thenReturn(1);

        TransferJob finished = runner.run(job);

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.CANCELLED);
        verify(repository)
                .finalizeCancelledIfOwned(
                        eq(job.getId()),
                        eq("worker-1"),
                        eq(0),
                        isNull(),
                        eq(1L),
                        eq(0L),
                        eq(10L),
                        eq(0L),
                        any(),
                        any());
    }

    @Test
    void aWorkerThatLostOwnershipStopsMakingFurtherObjectMoverAndDeleteCalls() {
        sourceHolds(object("a/one.txt", 10), object("a/two.txt", 20));
        // The first two calls are the first object's own unconditional pre-copy flush and its
        // pre-delete write, both of which must succeed so its copy and delete complete normally.
        // The third call, the object loop's own post-object heartbeat flush, is where the reaper's
        // reassignment is discovered; nothing about the second object may happen once this worker
        // learns it no longer owns the job.
        when(repository.recordProgress(any(), any(), anyInt(), anyLong(), anyLong(), anyLong(), anyLong(), any()))
                .thenReturn(1, 1, 0);

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        verify(mover, times(1)).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
        verify(gateway, times(1)).deleteObject(any(), any());
        verify(repository, never())
                .finalizeIfOwned(
                        any(), any(), anyInt(), any(), any(), anyLong(), anyLong(), anyLong(), anyLong(), any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.RUNNING);
    }

    @Test
    void aWorkerWhoseJobHasBeenSettledToCancelledMakesNoFurtherObjectMoverOrDeleteCalls() {
        sourceHolds(object("a/one.txt", 10), object("a/two.txt", 20));
        // The reaper settled this job's stale CANCELLING to CANCELLED while this worker's copy of
        // the first object was still in flight. The pre-delete recheck - not the next object's
        // top-of-loop check - is what catches it: it sees CANCELLED before the first object's own
        // delete lands, so that source is left alone too, and the second object is never attempted.
        when(repository.findOwnershipById(any()))
                .thenReturn(
                        Optional.of(new JobOwnership(TransferStatus.RUNNING, null, 0)),
                        Optional.of(new JobOwnership(TransferStatus.CANCELLED, null, 0)));

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        verify(mover, times(1)).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
        verify(gateway, never()).deleteObject(any(), any());
        verify(repository, never())
                .finalizeIfOwned(
                        any(), any(), anyInt(), any(), any(), anyLong(), anyLong(), anyLong(), anyLong(), any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.RUNNING);
    }

    @Test
    void aCancelArrivingAfterTheCopyButBeforeTheDeleteLeavesTheSourceInPlaceAndDoesNotCountTheObject() {
        sourceHolds(object("a/one.txt", 10));
        // A single copy call can block past the heartbeat timeout; by the time it returns, this
        // job may already be CANCELLING. There is no next loop iteration to catch it here - the
        // recheck immediately before the delete has to.
        when(repository.findOwnershipById(any()))
                .thenReturn(
                        Optional.of(new JobOwnership(TransferStatus.RUNNING, null, 0)),
                        Optional.of(new JobOwnership(TransferStatus.CANCELLING, null, 0)));

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        verify(mover, times(1)).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
        verify(gateway, never()).deleteObject(any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.CANCELLED);
        assertThat(finished.getObjectsDone()).isEqualTo(0);
    }

    @Test
    void aCancelArrivingDuringThePreDeleteMetadataHeadIsCaughtBeforeTheDeleteLands() {
        sourceHolds(object("a/one.txt", 10));
        // The recheck right after the copy returns still sees RUNNING; the metadata HEAD that
        // follows blocks too, so this simulates a cancellation landing during exactly that call -
        // only a second check, immediately after the HEAD returns, can catch it before the delete.
        AtomicInteger headCalls = new AtomicInteger();
        when(gateway.getObjectMetadata("src", "a/one.txt")).thenAnswer(invocation -> {
            if (headCalls.incrementAndGet() == 2) {
                when(repository.findOwnershipById(any()))
                        .thenReturn(Optional.of(new JobOwnership(TransferStatus.CANCELLING, null, 0)));
            }
            return new ObjectMeta(
                    Map.of("ETag", "\"unchanged\"", "Last-Modified", UNCHANGED_LAST_MODIFIED), Map.of(), null);
        });

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        verify(gateway, never()).deleteObject(any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.CANCELLED);
        assertThat(finished.getObjectsDone()).isEqualTo(0);
    }

    @Test
    void moveLeavesTheSourceAloneAndFailsTheObjectWhenItsETagChangesBetweenCopyAndDelete() {
        sourceHolds(object("a/one.txt", 10));
        // Another client wrote to the source key after our copy read it. Deleting now would
        // destroy content this transfer never actually copied anywhere. Last-modified is held
        // fixed so the failure is attributable to the ETag alone.
        when(gateway.getObjectMetadata("src", "a/one.txt"))
                .thenReturn(new ObjectMeta(
                        Map.of("ETag", "\"before\"", "Last-Modified", UNCHANGED_LAST_MODIFIED), Map.of(), null))
                .thenReturn(new ObjectMeta(
                        Map.of("ETag", "\"after\"", "Last-Modified", UNCHANGED_LAST_MODIFIED), Map.of(), null));

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        verify(gateway, never()).deleteObject(any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(finished.getObjectsDone()).isEqualTo(0);
        assertThat(finished.getObjectsFailed()).isEqualTo(1);
        assertThat(finished.getErrorText()).contains("changed");
    }

    @Test
    void aSourceThatNeverReportsLastModifiedIsTreatedAsAnUnconfirmedChangeNotAsUnchanged() {
        sourceHolds(object("a/one.txt", 10));
        // Identical ETag and headers on both reads: only the explicit lastModified() null-guard,
        // not a raw map comparison, can call this "changed".
        ObjectMeta noLastModified = new ObjectMeta(Map.of("ETag", "\"same\""), Map.of(), null);
        when(gateway.getObjectMetadata("src", "a/one.txt")).thenReturn(noLastModified, noLastModified);

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        verify(gateway, never()).deleteObject(any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(finished.getErrorText()).contains("changed");
    }

    @Test
    void aJobReassignedToASecondWorkerStopsRatherThanContinuingOnItsBareRunningStatus() {
        sourceHolds(object("a/one.txt", 10));
        TransferJob job = job(TransferMode.MOVE);
        job.setWorkerId("worker-1");
        job.setAttempt(0);
        // The reaper reassigned this job to a second worker; the row reads RUNNING again
        // immediately, under the new claim - status alone cannot tell the two apart from this
        // worker's own claim still being current.
        when(repository.findOwnershipById(job.getId()))
                .thenReturn(Optional.of(new JobOwnership(TransferStatus.RUNNING, "worker-2", 1)));

        TransferJob finished = runner.run(job);

        verify(mover, never()).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
        verify(gateway, never()).deleteObject(any(), any());
        assertThat(finished.getObjectsDone()).isEqualTo(0);
    }

    @Test
    void aJobWhoseStatusHasAlreadySettledStopsEvenThoughWorkerAndAttemptStillMatch() {
        sourceHolds(object("a/one.txt", 10));
        TransferJob job = job(TransferMode.MOVE);
        job.setWorkerId("worker-1");
        job.setAttempt(0);
        // The reaper settling a stale CANCELLING job to CANCELLED never clears workerId/attempt, so
        // those still match; only the status = RUNNING guard catches it.
        when(repository.findOwnershipById(job.getId()))
                .thenReturn(Optional.of(new JobOwnership(TransferStatus.CANCELLED, "worker-1", 0)));

        TransferJob finished = runner.run(job);

        verify(mover, never()).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
        verify(gateway, never()).deleteObject(any(), any());
        assertThat(finished.getObjectsDone()).isEqualTo(0);
    }

    @Test
    void moveLeavesTheSourceAloneWhenOnlyItsMetadataChangedEvenThoughTheETagDidNot() {
        sourceHolds(object("a/one.txt", 10));
        // Another client replaced only the object's metadata - a self-copy over the same payload -
        // after our copy read it. The ETag, derived from the payload, survives unchanged; only
        // last-modified moves.
        Date before = new Date(1_000_000L);
        Date after = new Date(2_000_000L);
        when(gateway.getObjectMetadata("src", "a/one.txt"))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"same\"", "Last-Modified", before), Map.of(), null))
                .thenReturn(new ObjectMeta(Map.of("ETag", "\"same\"", "Last-Modified", after), Map.of(), null));

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        verify(gateway, never()).deleteObject(any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(finished.getObjectsFailed()).isEqualTo(1);
        assertThat(finished.getErrorText()).contains("changed");
    }

    @Test
    void moveStillDeletesWhenTheTwoReadsAreSeparateObjectsThatHappenToBeEqual() {
        // The shared stub hands the same ObjectMeta instance to both HEADs, so every other delete
        // test compares a map with itself. The guard now rests on the raw map comparing by value:
        // if a value type ever stopped doing that, every MOVE in production would refuse to delete
        // and this suite would stay green. Two separately built, equal reads is what notices.
        sourceHolds(object("a/one.txt", 10));
        Date first = new Date(1_000_000L);
        Date second = new Date(1_000_000L);
        when(gateway.getObjectMetadata("src", "a/one.txt"))
                .thenReturn(new ObjectMeta(
                        Map.of("ETag", new String("\"same\""), "Last-Modified", first, "Content-Type", "text/plain"),
                        Map.of("stage", new String("final")),
                        null))
                .thenReturn(new ObjectMeta(
                        Map.of("ETag", new String("\"same\""), "Last-Modified", second, "Content-Type", "text/plain"),
                        Map.of("stage", new String("final")),
                        null));

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        verify(gateway).deleteObject("src", "a/one.txt");
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
    }

    @Test
    void theRefusalNamesWhichFieldChangedRatherThanJustSayingItDid() {
        sourceHolds(object("a/one.txt", 10));
        Date sameSecond = new Date(1_000_000L);
        when(gateway.getObjectMetadata("src", "a/one.txt"))
                .thenReturn(new ObjectMeta(
                        Map.of("ETag", "\"same\"", "Last-Modified", sameSecond, "Cache-Control", "max-age=60"),
                        Map.of(),
                        null))
                .thenReturn(new ObjectMeta(
                        Map.of("ETag", "\"same\"", "Last-Modified", sameSecond, "Cache-Control", "no-store"),
                        Map.of(),
                        null));

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        assertThat(finished.getErrorText()).contains("Cache-Control");
    }

    @Test
    void moveLeavesTheSourceAloneWhenAMetadataReplacementLandedInTheSameSecondAsThePreviousWrite() {
        sourceHolds(object("a/one.txt", 10));
        // Last-Modified has one-second resolution, so a metadata replacement landing in the same
        // second as the object's own previous write moves neither it nor the ETag. The metadata
        // itself is the only thing that differs.
        Date sameSecond = new Date(1_000_000L);
        when(gateway.getObjectMetadata("src", "a/one.txt"))
                .thenReturn(new ObjectMeta(
                        Map.of("ETag", "\"same\"", "Last-Modified", sameSecond), Map.of("stage", "draft"), null))
                .thenReturn(new ObjectMeta(
                        Map.of("ETag", "\"same\"", "Last-Modified", sameSecond), Map.of("stage", "final"), null));

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        verify(gateway, never()).deleteObject(any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(finished.getObjectsFailed()).isEqualTo(1);
        assertThat(finished.getErrorText()).contains("changed");
    }

    @Test
    void moveLeavesTheSourceAloneWhenOnlyItsCacheControlChangedWithinTheSameSecond() {
        sourceHolds(object("a/one.txt", 10));
        Date sameSecond = new Date(1_000_000L);
        when(gateway.getObjectMetadata("src", "a/one.txt"))
                .thenReturn(new ObjectMeta(
                        Map.of("ETag", "\"same\"", "Last-Modified", sameSecond, "Cache-Control", "max-age=60"),
                        Map.of(),
                        null))
                .thenReturn(new ObjectMeta(
                        Map.of("ETag", "\"same\"", "Last-Modified", sameSecond, "Cache-Control", "no-store"),
                        Map.of(),
                        null));

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        verify(gateway, never()).deleteObject(any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(finished.getErrorText()).contains("changed");
    }

    @Test
    void moveLeavesTheSourceAloneWhenOnlyItsContentTypeChangedWithinTheSameSecond() {
        sourceHolds(object("a/one.txt", 10));
        Date sameSecond = new Date(1_000_000L);
        when(gateway.getObjectMetadata("src", "a/one.txt"))
                .thenReturn(new ObjectMeta(
                        Map.of("ETag", "\"same\"", "Last-Modified", sameSecond, "Content-Type", "text/plain"),
                        Map.of(),
                        null))
                .thenReturn(new ObjectMeta(
                        Map.of("ETag", "\"same\"", "Last-Modified", sameSecond, "Content-Type", "text/csv"),
                        Map.of(),
                        null));

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        verify(gateway, never()).deleteObject(any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(finished.getErrorText()).contains("changed");
    }

    @Test
    void aSourceThatGrewBeforeThePinnedHeadIsMovedCompletelyRatherThanTruncatedAndDeleted() {
        // Enumerated at 6 MiB - already over the lowered 5 MiB part-size threshold below, so this
        // selects multipart either way - but by the time ObjectMover's pinning HEAD runs, the
        // source has grown to 12 MiB. Nothing changes again after that HEAD, so the pre-delete
        // recheck (ETag and last-modified, both from the same later reads) sees no further change
        // and lets the delete through - correctly, as long as the copy itself carried the complete
        // grown revision rather than stopping at the stale enumerated length.
        properties.setPartSizeBytes(5L * 1024 * 1024);
        runner = new TransferRunner(
                connections,
                clients,
                new ObjectMover(properties),
                repository,
                objects,
                uploads,
                properties,
                transactions);
        long enumeratedSize = 6L * 1024 * 1024;
        long actualSize = 12L * 1024 * 1024;
        when(gateway.listPage(eq("src"), eq("a/"), isNull(), anyInt(), isNull()))
                .thenReturn(new ObjectPage(List.of(object("a/big.bin", enumeratedSize)), List.of(), null));
        when(gateway.getObjectMetadata("src", "a/big.bin"))
                .thenReturn(new ObjectMeta(
                        Map.of(
                                "ETag",
                                "\"grown\"",
                                "Last-Modified",
                                UNCHANGED_LAST_MODIFIED,
                                "Content-Length",
                                actualSize),
                        Map.of(),
                        null));
        when(gateway.createMultipartUpload(eq("dst"), eq("b/big.bin"), any())).thenReturn("u-move");
        when(gateway.getObjectRange(eq("src"), eq("a/big.bin"), anyLong(), anyLong(), eq("\"grown\"")))
                .thenAnswer(call -> {
                    long length = (long) call.getArgument(3) - (long) call.getArgument(2) + 1;
                    return new StoredObjectContent(new ByteArrayInputStream(new byte[(int) length]), length);
                });
        when(gateway.uploadPart(eq("dst"), eq("b/big.bin"), eq("u-move"), anyInt(), any()))
                .thenReturn("etag");

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<MultipartPart>> parts = ArgumentCaptor.forClass(List.class);
        verify(gateway).completeMultipartUpload(eq("dst"), eq("b/big.bin"), eq("u-move"), parts.capture());
        assertThat(parts.getValue()).hasSize(3); // 12 MiB at 5 MiB parts: 5 + 5 + 2, not 6 MiB truncated to 2
        verify(gateway).deleteObject("src", "a/big.bin");
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
    }

    /**
     * The per-part checkpoint write is fenced exactly like every other write off a detached job,
     * so a cancel arriving mid-transfer is caught at the very next part - not gated by a
     * separate ~2-second interval the way the old per-part cancel check once was, since every part
     * already does its own fenced write regardless.
     */
    @Test
    void aCancelDuringAHugeMultipartObjectStopsAtTheNextPartRatherThanWaitingForItToFinish() {
        sourceHolds(object("a/huge.bin", 1));
        // The top-of-loop cancel check (before this object starts) still sees RUNNING; the part
        // callback's own check, firing after the first part completes, is the one that sees the
        // cancel that arrived mid-transfer.
        when(repository.findOwnershipById(any()))
                .thenReturn(
                        Optional.of(new JobOwnership(TransferStatus.RUNNING, null, 0)),
                        Optional.of(new JobOwnership(TransferStatus.CANCELLING, null, 0)));
        when(mover.copy(any(), any(), anyBoolean(), any(), any(), any(), any())).thenAnswer(invocation -> {
            ObjectMover.MultipartCheckpoint checkpoint = invocation.getArgument(5);
            checkpoint.partCompleted(new MultipartPart(1, "etag"));
            throw new AssertionError("mover.copy should not run to completion once cancelled mid-transfer");
        });

        TransferJob finished = runner.run(job(TransferMode.COPY));

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.CANCELLED);
    }

    @Test
    void enumerationUsesPagedListing() {
        when(gateway.listPage(eq("src"), eq("a/"), isNull(), anyInt(), isNull()))
                .thenReturn(new ObjectPage(List.of(object("a/one.txt", 10)), List.of(), null));

        TransferJob finished = runner.run(job(TransferMode.COPY));

        assertThat(finished.getObjectsTotal()).isEqualTo(1);
    }

    @Test
    void enumerationFailsClearlyWhenTheCeilingIsExceededRatherThanBufferingEverything() {
        List<S3ObjectBrief> firstPage =
                IntStream.range(0, 60_000).mapToObj(i -> object("a/f" + i, 1)).toList();
        List<S3ObjectBrief> secondPage =
                IntStream.range(0, 40_001).mapToObj(i -> object("a/g" + i, 1)).toList();
        when(gateway.listPage(eq("src"), eq("a/"), isNull(), anyInt(), isNull()))
                .thenReturn(new ObjectPage(firstPage, List.of(), "next-token"));
        when(gateway.listPage(eq("src"), eq("a/"), isNull(), anyInt(), eq("next-token")))
                .thenReturn(new ObjectPage(secondPage, List.of(), null));

        TransferJob finished = runner.run(job(TransferMode.COPY));

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(finished.getErrorText()).contains("100000");
        // The ceiling is crossed while accumulating the second page; a third page is never fetched.
        verify(gateway, times(2)).listPage(any(), any(), any(), anyInt(), any());
    }

    @Test
    void anExplicitKeyListIsResolvedFromOneListingRatherThanOneHeadPerKey() {
        TransferJob selection = job(TransferMode.COPY);
        selection.setSourceKeys("[\"a/one.txt\"]");
        sourceHolds(object("a/one.txt", 10), object("a/two.txt", 20));

        TransferJob finished = runner.run(selection);

        assertThat(finished.getObjectsTotal()).isEqualTo(1);
        verify(gateway, never()).getObjectMetadata(any(), any());
        verify(mover)
                .copy(
                        any(),
                        any(),
                        anyBoolean(),
                        eq(new ObjectCopy("src", "a/one.txt", 10, "dst", "b/one.txt")),
                        any(),
                        any(),
                        any());
    }

    @Test
    void aRequestedKeyMissingFromTheListingIsCountedAsFailedRatherThanSilentlyDropped() {
        TransferJob selection = job(TransferMode.COPY);
        // Never existed, or deleted before this worker got to it - either way the listing never
        // returns it, and it must not just vanish from the count.
        selection.setSourceKeys("[\"a/one.txt\",\"a/gone.txt\"]");
        sourceHolds(object("a/one.txt", 10));

        TransferJob finished = runner.run(selection);

        assertThat(finished.getObjectsTotal()).isEqualTo(2);
        assertThat(finished.getObjectsDone()).isEqualTo(1);
        assertThat(finished.getObjectsFailed()).isEqualTo(1);
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.PARTIAL);
        assertThat(finished.getErrorText()).contains("a/gone.txt");
    }

    @Test
    void aJobNamingOnlyKeysThatNoLongerExistFailsRatherThanReportingSuccess() {
        TransferJob selection = job(TransferMode.COPY);
        selection.setSourceKeys("[\"a/gone.txt\"]");
        sourceHolds();

        TransferJob finished = runner.run(selection);

        assertThat(finished.getObjectsTotal()).isEqualTo(1);
        assertThat(finished.getObjectsDone()).isEqualTo(0);
        assertThat(finished.getObjectsFailed()).isEqualTo(1);
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(finished.getErrorText()).contains("a/gone.txt");
        verify(mover, never()).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
    }

    private List<TransferJobObject> capturedObjectRecords() {
        verify(objects, atLeastOnce()).saveAll(any());
        return savedRecords;
    }

    /** Stubs what {@code priorSuccesses} would read back for this job — this job's own durable
     *  evidence of what it already moved, from an earlier attempt. */
    private void priorSuccesses(TransferJob job, PriorSuccess... successes) {
        when(objects.findSucceededByJobId(job.getId())).thenReturn(List.of(successes));
    }

    @Test
    void aCopiedObjectWritesARowRecordingWhatHappened() {
        sourceHolds(object("a/one.txt", 10));

        runner.run(job(TransferMode.COPY));

        List<TransferJobObject> recorded = capturedObjectRecords();
        assertThat(recorded).hasSize(1);
        TransferJobObject record = recorded.get(0);
        assertThat(record.getSourceKey()).isEqualTo("a/one.txt");
        assertThat(record.getDestinationKey()).isEqualTo("b/one.txt");
        assertThat(record.getOutcome()).isEqualTo(TransferObjectOutcome.SUCCEEDED);
        assertThat(record.getBytes()).isEqualTo(10);
        assertThat(record.getServerSide()).isFalse();
        assertThat(record.getErrorText()).isNull();
    }

    @Test
    void aServerSideCopyRecordsItAsServerSideOnItsRow() {
        sourceHolds(object("a/one.txt", 10));
        when(mover.copy(any(), any(), anyBoolean(), any(), any(), any(), any())).thenReturn(true);

        runner.run(job(TransferMode.COPY));

        assertThat(capturedObjectRecords().get(0).getServerSide()).isTrue();
    }

    @Test
    void aFailedObjectRecordsItsFailureReasonOnItsRow() {
        sourceHolds(object("a/one.txt", 10));
        when(mover.copy(any(), any(), anyBoolean(), any(), any(), any(), any()))
                .thenThrow(new IllegalStateException("denied"));

        runner.run(job(TransferMode.COPY));

        List<TransferJobObject> recorded = capturedObjectRecords();
        assertThat(recorded).hasSize(1);
        TransferJobObject record = recorded.get(0);
        assertThat(record.getSourceKey()).isEqualTo("a/one.txt");
        assertThat(record.getOutcome()).isEqualTo(TransferObjectOutcome.FAILED);
        assertThat(record.getErrorText()).contains("denied");
    }

    /**
     * The exception an expired call timeout raises: it must be recorded exactly like any
     * other failure this class already handles, and not treated as a lost claim or a cancel just
     * because it happened to come from the SDK's own timer rather than the provider. A checkpoint
     * this attempt already opened - simulating a timeout mid-multipart, after {@code
     * uploadStarted} landed but before the object finished - must survive the failure untouched,
     * so a later attempt resumes it rather than starting over.
     */
    @Test
    void anApiCallTimeoutIsRecordedAsAFailedObjectAndLeavesAnyOpenCheckpointResumable() {
        sourceHolds(object("a/huge.bin", 1));
        ObjectAttributes attributes = new ObjectAttributes("text/plain", null, null, null, null, Map.of());
        when(mover.copy(any(), any(), anyBoolean(), any(), any(), any(), any())).thenAnswer(invocation -> {
            ObjectMover.MultipartCheckpoint checkpoint = invocation.getArgument(5);
            checkpoint.uploadStarted("u-1", 5L * 1024 * 1024, "\"etag\"", attributes, List.of());
            throw ApiCallTimeoutException.create(150_000);
        });

        runner.run(job(TransferMode.COPY));

        List<TransferJobObject> recorded = capturedObjectRecords();
        assertThat(recorded).hasSize(1);
        TransferJobObject record = recorded.get(0);
        assertThat(record.getOutcome()).isEqualTo(TransferObjectOutcome.FAILED);
        // A message a person reading the job's error text can actually act on, not a bare class
        // name or "an error occurred" - the SDK's own text already names what happened.
        assertThat(record.getErrorText()).contains("did not complete before the specified timeout");
        verify(uploads, atLeastOnce()).save(any());
        verify(uploads, never()).deleteByJobIdAndSourceKeyIn(any(), any());
    }

    @Test
    void aMissingRequestedKeyAlsoWritesAFailedRowNotJustTheJobsCounters() {
        TransferJob selection = job(TransferMode.COPY);
        selection.setSourceKeys("[\"a/gone.txt\"]");
        sourceHolds();

        runner.run(selection);

        List<TransferJobObject> recorded = capturedObjectRecords();
        assertThat(recorded).hasSize(1);
        TransferJobObject record = recorded.get(0);
        assertThat(record.getSourceKey()).isEqualTo("a/gone.txt");
        assertThat(record.getOutcome()).isEqualTo(TransferObjectOutcome.FAILED);
        assertThat(record.getErrorText()).contains("does not exist");
    }

    /**
     * A requeued job re-copies every object, so the same source key finishes more than once across
     * attempts. Every flush deletes any row already there for the keys it is about to (re)write,
     * unconditionally, before inserting - proving the mechanism that lets a second attempt's row
     * replace the first rather than collide with the table's (job, source key) unique constraint.
     */
    @Test
    void anObjectThatFinishesOnASecondAttemptHasItsRowReplacedNotDuplicated() {
        sourceHolds(object("a/one.txt", 10));
        TransferJob job = job(TransferMode.COPY);

        runner.run(job);
        runner.run(job);

        verify(objects, times(2)).deleteByJobIdAndSourceKeyIn(eq(job.getId()), eq(List.of("a/one.txt")));
    }

    /**
     * A missing key's record is added to {@code pending} before the loop even starts, so this job's
     * batch is already non-empty by the time the very first cancel check runs — proving STOP
     * genuinely discards pending rows rather than merely never having accumulated any. The version
     * of this test with nothing pending yet would still pass even with the discard removed outright,
     * since an empty batch flushes nothing regardless.
     */
    @Test
    void aJobReassignedBeforeAnyObjectRunsDiscardsItsAlreadyPendingBatchRatherThanFlushingIt() {
        TransferJob selection = job(TransferMode.COPY);
        selection.setSourceKeys("[\"a/gone.txt\",\"a/one.txt\"]");
        sourceHolds(object("a/one.txt", 10));
        // The reaper reassigned this job before this worker ever got past its first check; nothing
        // pending may be written for a job this worker no longer owns.
        when(repository.findOwnershipById(any()))
                .thenReturn(Optional.of(new JobOwnership(TransferStatus.RUNNING, "worker-2", 1)));

        runner.run(selection);

        verify(objects, never()).saveAll(any());
        verify(objects, never()).deleteByJobIdAndSourceKeyIn(any(), any());
    }

    @Test
    void moveWritesTheObjectsRowBeforeDeletingItsSource() {
        sourceHolds(object("a/one.txt", 10));

        runner.run(job(TransferMode.MOVE));

        InOrder order = Mockito.inOrder(objects, gateway);
        order.verify(objects).saveAll(any());
        order.verify(gateway).deleteObject("src", "a/one.txt");
    }

    /**
     * Finding A: {@code moveOne}'s own delete failing right after its SUCCEEDED row was flushed must
     * not turn into a FAILED row overwriting it - {@code moveAll}'s catch used to decide this off
     * {@code prior}, which is always null on this path by construction and so cannot know the row was
     * just written. An absent source, the same as {@code resumeInterruptedDelete} already treats it,
     * means the delete actually landed (or ran and only its confirmation was lost) - a clean success,
     * not a failure at all.
     */
    @Test
    void aMoveWhoseDeleteFailsButTheSourceIsAlreadyGoneStillFinishesAsSucceeded() {
        sourceHolds(object("a/one.txt", 10));
        Mockito.doThrow(new RuntimeException("timed out")).when(gateway).deleteObject("src", "a/one.txt");
        when(gateway.doesObjectExist("src", "a/one.txt")).thenReturn(false);

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
        assertThat(finished.getObjectsDone()).isEqualTo(1);
        assertThat(finished.getObjectsFailed()).isEqualTo(0);
        List<TransferJobObject> forKey = capturedObjectRecords().stream()
                .filter(record -> record.getSourceKey().equals("a/one.txt"))
                .toList();
        assertThat(forKey).hasSize(1);
        assertThat(forKey.getFirst().getOutcome()).isEqualTo(TransferObjectOutcome.SUCCEEDED);
    }

    /**
     * The other half of finding A: a delete that genuinely fails, source confirmed still present,
     * proves the copy landed but not that the delete did - the row must survive exactly as {@code
     * flushOne} wrote it for a later attempt's {@code resumeInterruptedDelete} to find and finish.
     */
    @Test
    void aMoveWhoseDeleteGenuinelyFailsLeavesTheSucceededRowUntouched() {
        sourceHolds(object("a/one.txt", 10));
        Mockito.doThrow(new RuntimeException("access denied")).when(gateway).deleteObject("src", "a/one.txt");
        when(gateway.doesObjectExist("src", "a/one.txt")).thenReturn(true);

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(finished.getObjectsDone()).isEqualTo(0);
        assertThat(finished.getObjectsFailed()).isEqualTo(1);
        assertThat(finished.getErrorText()).contains("access denied");
        // The trap: writing a second, FAILED record here would delete-then-replace the SUCCEEDED row
        // flushOne already wrote, discarding the only evidence the copy landed (a false report, through
        // this door instead of a retry's).
        List<TransferJobObject> forKey = capturedObjectRecords().stream()
                .filter(record -> record.getSourceKey().equals("a/one.txt"))
                .toList();
        assertThat(forKey).hasSize(1);
        assertThat(forKey.getFirst().getOutcome()).isEqualTo(TransferObjectOutcome.SUCCEEDED);
    }

    /**
     * The sub-case most likely in practice: a delete that fails because the provider is throttling
     * or unreachable is usually followed by a confirmation HEAD failing the same way, not by a clean
     * answer either way. Nothing is established by either failure, so this must land exactly like a
     * genuine delete failure - the confirmation attempt's own exception must never be allowed to
     * escape as a plain, untyped failure and reach moveAll's catch with prior still null.
     */
    @Test
    void aMoveWhoseDeleteFailsAndWhoseConfirmationAlsoFailsLeavesTheSucceededRowUntouched() {
        sourceHolds(object("a/one.txt", 10));
        Mockito.doThrow(new RuntimeException("timed out")).when(gateway).deleteObject("src", "a/one.txt");
        when(gateway.doesObjectExist("src", "a/one.txt"))
                .thenThrow(StorageException.service("SlowDown", 503, "slow down", null));

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(finished.getObjectsDone()).isEqualTo(0);
        assertThat(finished.getObjectsFailed()).isEqualTo(1);
        // The trap this reproduces: a raw StorageException from doesObjectExist reaching moveAll's
        // catch with prior == null used to write a second, FAILED record here, replacing the
        // SUCCEEDED row flushOne already durably wrote.
        List<TransferJobObject> forKey = capturedObjectRecords().stream()
                .filter(record -> record.getSourceKey().equals("a/one.txt"))
                .toList();
        assertThat(forKey).hasSize(1);
        assertThat(forKey.getFirst().getOutcome()).isEqualTo(TransferObjectOutcome.SUCCEEDED);
    }

    @Test
    void moveNeverDeletesWhenItsPreDeleteRowWriteLosesTheOwnershipFence() {
        sourceHolds(object("a/one.txt", 10));
        // The pre-delete write shares its ownership fence with recordProgress; losing it must stop
        // the delete cold, exactly as a lost claim discovered any other way already does. The first
        // call is moveOne's own unconditional pre-copy flush, which must still succeed so the copy
        // - and so the pre-delete write this test actually targets - runs at all.
        when(repository.recordProgress(any(), any(), anyInt(), anyLong(), anyLong(), anyLong(), anyLong(), any()))
                .thenReturn(1, 0);

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        verify(mover, times(1)).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
        verify(gateway, never()).deleteObject(any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.RUNNING);
    }

    @Test
    void aBatchFlushesOnceItsRowCountReachesTheCapEvenWithAnEffectivelyInfiniteHeartbeat() {
        properties.setHeartbeatTimeout(Duration.ofHours(24));
        runner =
                new TransferRunner(connections, clients, mover, repository, objects, uploads, properties, transactions);
        // Enough for the immediate first flush (1), then two more full batches at the cap.
        S3ObjectBrief[] many = IntStream.range(0, 2001)
                .mapToObj(i -> object("a/file" + i + ".txt", 1))
                .toArray(S3ObjectBrief[]::new);
        sourceHolds(many);

        runner.run(job(TransferMode.COPY));

        // A call-count assertion would pass even with the cap deleted; assert on batch sizes instead.
        assertThat(savedBatchSizes).allSatisfy(size -> assertThat(size).isLessThanOrEqualTo(1000));
        assertThat(savedBatchSizes).containsExactly(1, 1000, 1000);
    }

    @Test
    void aMissingKeysRecordedTimeIsNotStampedBeforeRealWorkEvenStarts() {
        TransferJob selection = job(TransferMode.COPY);
        selection.setSourceKeys("[\"a/gone.txt\",\"a/one.txt\"]");
        sourceHolds(object("a/one.txt", 10));
        // A real gap between "the missing key is known" (recordTotals, before the loop starts) and
        // "the real object finishes" - long enough that a construction-time stamp and a flush-time
        // stamp are distinguishable, rather than tied by clock resolution.
        when(mover.copy(any(), any(), anyBoolean(), any(), any(), any(), any())).thenAnswer(invocation -> {
            Thread.sleep(50);
            return false;
        });

        runner.run(selection);

        List<TransferJobObject> recorded = capturedObjectRecords();
        TransferJobObject missing = recorded.stream()
                .filter(record -> record.getSourceKey().equals("a/gone.txt"))
                .findFirst()
                .orElseThrow();
        TransferJobObject real = recorded.stream()
                .filter(record -> record.getSourceKey().equals("a/one.txt"))
                .findFirst()
                .orElseThrow();
        assertThat(missing.getFinishedAt()).isAfterOrEqualTo(real.getFinishedAt());
    }

    @Test
    void aMoveNeverDeletesTheSourceWhenItsPreDeleteRowCouldNotBeWritten() {
        sourceHolds(object("a/one.txt", 10));
        // On MOVE the row is written before the delete precisely so the delete is never the only
        // record that the object moved. If a write failure were swallowed the way a batch flush
        // swallows one, the delete would go ahead with nothing saying it happened - which is the
        // outcome writing-before-deleting exists to prevent.
        Mockito.doThrow(new DataIntegrityViolationException("boom"))
                .when(objects)
                .saveAll(any());

        TransferJob finished = runner.run(job(TransferMode.MOVE));

        verify(gateway, never()).deleteObject(any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(finished.getObjectsFailed()).isEqualTo(1);
    }

    @Test
    void aBookkeepingFailureRecordingObjectRowsDoesNotFailTheWholeTransfer() {
        sourceHolds(object("a/one.txt", 10));
        // doThrow, not when(...).thenThrow(...): saveAll already has a stateful thenAnswer stub from
        // setUp(), and re-stubbing it with when(...) would invoke that existing answer with a null
        // argument as part of Mockito's own bookkeeping, throwing before this test even runs.
        Mockito.doThrow(new DataIntegrityViolationException("boom"))
                .when(objects)
                .saveAll(any());

        TransferJob finished = runner.run(job(TransferMode.COPY));

        // The object genuinely copied; a row-recording problem must not turn that into FAILED.
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
        verify(repository)
                .finalizeIfOwned(
                        any(),
                        any(),
                        anyInt(),
                        eq(TransferStatus.SUCCEEDED),
                        any(),
                        anyLong(),
                        anyLong(),
                        anyLong(),
                        anyLong(),
                        any(),
                        any());
    }

    @Test
    void aRolledBackFlushResetsAnyIdHibernateAlreadyAssignedSoARetryWouldInsertRatherThanMerge() {
        sourceHolds(object("a/one.txt", 10));
        // doAnswer, not when(...).thenAnswer(...): saveAll already has a stateful thenAnswer stub
        // from setUp(), and re-stubbing it with when(...) would invoke that existing answer with a
        // null argument as part of Mockito's own bookkeeping, throwing before this test even runs.
        Mockito.doAnswer(invocation -> {
                    List<TransferJobObject> batch = invocation.getArgument(0);
                    // Mimics GenerationType.UUID: a real persist() assigns the id in memory
                    // immediately, even though the transaction it happened in is about to roll back.
                    batch.forEach(record -> record.setId(UUID.randomUUID()));
                    savedRecords.addAll(new ArrayList<>(batch));
                    return batch;
                })
                .when(objects)
                .saveAll(any());
        // The first call is moveOne's own unconditional pre-copy flush, which must still succeed so
        // the copy runs and reaches the batch flush this test actually targets - only that later
        // call needs to lose the fence for the rollback-and-reset behaviour under test to fire.
        when(repository.recordProgress(any(), any(), anyInt(), anyLong(), anyLong(), anyLong(), anyLong(), any()))
                .thenReturn(1, 0);

        runner.run(job(TransferMode.COPY));

        assertThat(savedRecords).hasSize(1);
        assertThat(savedRecords.get(0).getId()).isNull();
    }

    @Test
    void anObjectThisJobAlreadySucceededOnIsSkippedRatherThanRecopiedOnRetry() {
        TransferJob job = job(TransferMode.COPY);
        sourceHolds(object("a/one.txt", 10), object("a/two.txt", 20));
        priorSuccesses(job, new PriorSuccess("a/one.txt", 10, false, null));

        TransferJob finished = runner.run(job);

        verify(mover, never())
                .copy(
                        any(),
                        any(),
                        anyBoolean(),
                        eq(new ObjectCopy("src", "a/one.txt", 10, "dst", "b/one.txt")),
                        any(),
                        any(),
                        any());
        verify(mover)
                .copy(
                        any(),
                        any(),
                        anyBoolean(),
                        eq(new ObjectCopy("src", "a/two.txt", 20, "dst", "b/two.txt")),
                        any(),
                        any(),
                        any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
        assertThat(finished.getObjectsDone()).isEqualTo(2);
        assertThat(finished.getBytesDone()).isEqualTo(30);
    }

    @Test
    void aSkippedObjectCreditsItsBytesAndServerSideFlagFromTheStoredRowNotFromANewCopy() {
        TransferJob job = job(TransferMode.COPY);
        sourceHolds(object("a/one.txt", 10));
        priorSuccesses(job, new PriorSuccess("a/one.txt", 10, true, null));

        TransferJob finished = runner.run(job);

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
        assertThat(finished.getObjectsDone()).isEqualTo(1);
        assertThat(finished.getBytesDone()).isEqualTo(10);
        assertThat(finished.getServerSideBytes()).isEqualTo(10);
        verify(mover, never()).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
    }

    /**
     * A MOVE's row is written before {@code deleteObject} runs (see the design note), so a worker
     * that dies in that exact gap leaves a SUCCEEDED row with the source still present. A skip must
     * not just trust that row and leave the source dangling forever - it has to finish what the
     * earlier attempt started, verified against the exact revision that attempt captured.
     */
    /** A revision recorded before metadata carried the version id still matches the same object. */
    @Test
    void aRetriedMoveFinishesWhenOnlyTheVersionIdIsNewToTheMetadata() {
        TransferJob job = job(TransferMode.MOVE);
        sourceHolds(object("a/one.txt", 10));
        ObjectMeta recorded = new ObjectMeta(
                Map.of("ETag", "\"unchanged\"", "Last-Modified", UNCHANGED_LAST_MODIFIED), Map.of(), null);
        priorSuccesses(job, new PriorSuccess("a/one.txt", 10, false, TransferRunner.serializeRevision(recorded)));
        when(gateway.getObjectMetadata(any(), any()))
                .thenReturn(new ObjectMeta(
                        Map.of(
                                "ETag",
                                "\"unchanged\"",
                                "Last-Modified",
                                UNCHANGED_LAST_MODIFIED,
                                ObjectMeta.VERSION_ID,
                                "v7"),
                        Map.of(),
                        null));
        when(gateway.doesObjectExist("src", "a/one.txt")).thenReturn(true);

        TransferJob finished = runner.run(job);

        verify(gateway).deleteObject("src", "a/one.txt");
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
    }

    @Test
    void aRetriedMoveFinishesAnInterruptedDeleteWhenTheSourceStillMatchesItsRecordedRevision() {
        TransferJob job = job(TransferMode.MOVE);
        sourceHolds(object("a/one.txt", 10));
        ObjectMeta unchanged = new ObjectMeta(
                Map.of("ETag", "\"unchanged\"", "Last-Modified", UNCHANGED_LAST_MODIFIED), Map.of(), null);
        priorSuccesses(job, new PriorSuccess("a/one.txt", 10, false, TransferRunner.serializeRevision(unchanged)));
        when(gateway.doesObjectExist("src", "a/one.txt")).thenReturn(true);

        TransferJob finished = runner.run(job);

        verify(mover, never()).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
        verify(gateway).deleteObject("src", "a/one.txt");
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
        assertThat(finished.getObjectsDone()).isEqualTo(1);
        assertThat(finished.getBytesDone()).isEqualTo(10);
    }

    @Test
    void aClaimLostDuringAResumedDeletesMetadataHeadIsCaughtBeforeTheDeleteLands() {
        TransferJob job = job(TransferMode.MOVE);
        sourceHolds(object("a/one.txt", 10));
        ObjectMeta copied =
                new ObjectMeta(Map.of("ETag", "\"copied\"", "Last-Modified", UNCHANGED_LAST_MODIFIED), Map.of(), null);
        priorSuccesses(job, new PriorSuccess("a/one.txt", 10, false, TransferRunner.serializeRevision(copied)));
        when(gateway.doesObjectExist("src", "a/one.txt")).thenReturn(true);
        // The resumed path blocks on this HEAD exactly as moveOne does on its own, so the reaper can
        // hand the job to another worker while it runs. Only the check after it returns catches that.
        when(gateway.getObjectMetadata("src", "a/one.txt")).thenAnswer(invocation -> {
            when(repository.findOwnershipById(any()))
                    .thenReturn(Optional.of(new JobOwnership(TransferStatus.RUNNING, "another-worker", 9)));
            return copied;
        });

        runner.run(job);

        verify(gateway, never()).deleteObject(any(), any());
    }

    @Test
    void aRetriedPrefixMoveCountsWhatAnEarlierAttemptAlreadyMovedRatherThanReportingZeroOfZero() {
        TransferJob job = job(TransferMode.MOVE);
        // Every object of the prefix was moved by the first attempt, so the listing is now empty.
        // Nothing names them as missing either - a prefix has no key list to report against.
        when(gateway.listPage(eq("src"), eq("a/"), isNull(), anyInt(), isNull()))
                .thenReturn(new ObjectPage(List.of(), List.of(), null));
        priorSuccesses(
                job, new PriorSuccess("a/one.txt", 10, false, null), new PriorSuccess("a/two.txt", 20, true, null));
        when(gateway.doesObjectExist(eq("src"), any())).thenReturn(false);

        TransferJob finished = runner.run(job);

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
        assertThat(finished.getObjectsDone()).isEqualTo(2);
        assertThat(finished.getBytesDone()).isEqualTo(30);
        assertThat(finished.getServerSideBytes()).isEqualTo(20);
    }

    @Test
    void aResumedDeleteWhoseMetadataReadIsUnavailableKeepsItsSucceededRow() {
        TransferJob job = job(TransferMode.MOVE);
        sourceHolds(object("a/one.txt", 10));
        ObjectMeta copied =
                new ObjectMeta(Map.of("ETag", "\"copied\"", "Last-Modified", UNCHANGED_LAST_MODIFIED), Map.of(), null);
        priorSuccesses(job, new PriorSuccess("a/one.txt", 10, false, TransferRunner.serializeRevision(copied)));
        when(gateway.doesObjectExist("src", "a/one.txt")).thenReturn(true);
        // metadataOf turns this into null. Read as "changed" it would replace the row; it means only
        // that we could not look.
        when(gateway.getObjectMetadata("src", "a/one.txt"))
                .thenThrow(StorageException.client(true, "503 slow down", null));

        TransferJob finished = runner.run(job);

        assertThat(finished.getObjectsFailed()).isEqualTo(1);
        verify(gateway, never()).deleteObject(any(), any());
        verify(objects, never()).saveAll(any());
    }

    @Test
    void aResumedDeleteRefusedBecauseTheSourceChangedDoesReplaceTheRowWithAFailure() {
        TransferJob job = job(TransferMode.MOVE);
        sourceHolds(object("a/one.txt", 10));
        ObjectMeta copied =
                new ObjectMeta(Map.of("ETag", "\"copied\"", "Last-Modified", UNCHANGED_LAST_MODIFIED), Map.of(), null);
        priorSuccesses(job, new PriorSuccess("a/one.txt", 10, false, TransferRunner.serializeRevision(copied)));
        when(gateway.doesObjectExist("src", "a/one.txt")).thenReturn(true);
        when(gateway.getObjectMetadata("src", "a/one.txt"))
                .thenReturn(new ObjectMeta(
                        Map.of("ETag", "\"replaced\"", "Last-Modified", UNCHANGED_LAST_MODIFIED), Map.of(), null));

        runner.run(job);

        // The one case that has established something: the row is genuinely wrong, so it is replaced.
        // Every other failure leaves it alone, which is what the two tests below cover.
        verify(gateway, never()).deleteObject(any(), any());
        assertThat(capturedObjectRecords())
                .anyMatch(record -> record.getOutcome() == TransferObjectOutcome.FAILED
                        && "a/one.txt".equals(record.getSourceKey()));
    }

    @Test
    void aResumedDeleteWhoseExistenceCheckFailsKeepsItsSucceededRow() {
        TransferJob job = job(TransferMode.MOVE);
        sourceHolds(object("a/one.txt", 10));
        ObjectMeta copied =
                new ObjectMeta(Map.of("ETag", "\"copied\"", "Last-Modified", UNCHANGED_LAST_MODIFIED), Map.of(), null);
        priorSuccesses(job, new PriorSuccess("a/one.txt", 10, false, TransferRunner.serializeRevision(copied)));
        // The check that decides whether the delete already landed is itself unavailable. That
        // proves nothing about the object, and on a source already gone the row is the only record.
        when(gateway.doesObjectExist("src", "a/one.txt")).thenThrow(new IllegalStateException("503"));

        TransferJob finished = runner.run(job);

        assertThat(finished.getObjectsFailed()).isEqualTo(1);
        verify(objects, never()).saveAll(any());
    }

    @Test
    void aRevisionCarryingTypedHeadersAndUserMetadataSurvivesTheRoundTrip() {
        TransferJob job = job(TransferMode.MOVE);
        sourceHolds(object("a/one.txt", 10));
        ObjectMeta copied = new ObjectMeta(
                Map.of(
                        "ETag",
                        "\"copied\"",
                        "Last-Modified",
                        UNCHANGED_LAST_MODIFIED,
                        "Content-Length",
                        1234L,
                        "Cache-Control",
                        "max-age=60"),
                Map.of("stage", "final"),
                null);
        priorSuccesses(job, new PriorSuccess("a/one.txt", 10, false, TransferRunner.serializeRevision(copied)));
        when(gateway.doesObjectExist("src", "a/one.txt")).thenReturn(true);
        when(gateway.getObjectMetadata("src", "a/one.txt")).thenReturn(copied);

        TransferJob finished = runner.run(job);

        // The stored baseline is text and the live read is typed - a Long content length, a Date
        // last-modified. An unchanged object must still compare equal across that boundary.
        verify(gateway).deleteObject("src", "a/one.txt");
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
    }

    @Test
    void aResumedDeleteThatFailsButLeftNoSourceBehindKeepsItsSucceededRow() {
        TransferJob job = job(TransferMode.MOVE);
        sourceHolds(object("a/one.txt", 10));
        ObjectMeta unchanged = new ObjectMeta(
                Map.of("ETag", "\"unchanged\"", "Last-Modified", UNCHANGED_LAST_MODIFIED), Map.of(), null);
        priorSuccesses(job, new PriorSuccess("a/one.txt", 10, false, TransferRunner.serializeRevision(unchanged)));
        // Present when the resume starts, gone once the delete the caller never saw succeed lands.
        when(gateway.doesObjectExist("src", "a/one.txt")).thenReturn(true, false);
        Mockito.doThrow(new IllegalStateException("connection reset"))
                .when(gateway)
                .deleteObject("src", "a/one.txt");

        TransferJob finished = runner.run(job);

        // Recording this as a failure would replace the SUCCEEDED row, and with the source gone the
        // next attempt would call the key missing rather than moved.
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
        assertThat(finished.getObjectsFailed()).isEqualTo(0);
        assertThat(finished.getObjectsDone()).isEqualTo(1);
        // Nothing is written at all: the existing SUCCEEDED row already describes this key correctly,
        // and any write here would be the delete-then-insert that replaces it.
        verify(objects, never()).saveAll(any());
    }

    @Test
    void aResumedDeleteThatFailsWithTheSourceStillThereFailsTheObject() {
        TransferJob job = job(TransferMode.MOVE);
        sourceHolds(object("a/one.txt", 10));
        ObjectMeta unchanged = new ObjectMeta(
                Map.of("ETag", "\"unchanged\"", "Last-Modified", UNCHANGED_LAST_MODIFIED), Map.of(), null);
        priorSuccesses(job, new PriorSuccess("a/one.txt", 10, false, TransferRunner.serializeRevision(unchanged)));
        when(gateway.doesObjectExist("src", "a/one.txt")).thenReturn(true, true);
        Mockito.doThrow(new IllegalStateException("access denied"))
                .when(gateway)
                .deleteObject("src", "a/one.txt");

        TransferJob finished = runner.run(job);

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(finished.getObjectsFailed()).isEqualTo(1);
    }

    @Test
    void aRetriedMoveRefusesAndFailsTheObjectWhenTheSourceChangedSinceItWasCopied() {
        TransferJob job = job(TransferMode.MOVE);
        sourceHolds(object("a/one.txt", 10));
        ObjectMeta before =
                new ObjectMeta(Map.of("ETag", "\"before\"", "Last-Modified", UNCHANGED_LAST_MODIFIED), Map.of(), null);
        priorSuccesses(job, new PriorSuccess("a/one.txt", 10, false, TransferRunner.serializeRevision(before)));
        when(gateway.doesObjectExist("src", "a/one.txt")).thenReturn(true);
        // Another client wrote to the key after this job's earlier attempt copied it - deleting now
        // would destroy content this job never actually copied anywhere.
        when(gateway.getObjectMetadata("src", "a/one.txt"))
                .thenReturn(new ObjectMeta(
                        Map.of("ETag", "\"after\"", "Last-Modified", UNCHANGED_LAST_MODIFIED), Map.of(), null));

        TransferJob finished = runner.run(job);

        verify(gateway, never()).deleteObject(any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(finished.getObjectsFailed()).isEqualTo(1);
        assertThat(finished.getErrorText()).contains("changed");
    }

    @Test
    void aRetriedMoveWithNoStoredRevisionRefusesToDeleteRatherThanGuessing() {
        TransferJob job = job(TransferMode.MOVE);
        sourceHolds(object("a/one.txt", 10));
        // A row from before this column existed - there is nothing sound to compare the live source
        // against, so this must fail rather than either deleting blindly or skipping forever.
        priorSuccesses(job, new PriorSuccess("a/one.txt", 10, false, null));
        when(gateway.doesObjectExist("src", "a/one.txt")).thenReturn(true);

        TransferJob finished = runner.run(job);

        verify(gateway, never()).deleteObject(any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
        assertThat(finished.getErrorText()).contains("no source revision");
    }

    @Test
    void aRetriedMoveWhoseSourceIsAlreadyGoneIsACleanNoOp() {
        TransferJob job = job(TransferMode.MOVE);
        job.setSourceKeys("[\"a/one.txt\"]");
        // The earlier attempt's delete actually landed - the source is genuinely gone, not merely
        // missing from this attempt's own listing for some unrelated reason.
        sourceHolds();
        priorSuccesses(job, new PriorSuccess("a/one.txt", 10, false, null));
        when(gateway.doesObjectExist("src", "a/one.txt")).thenReturn(false);

        TransferJob finished = runner.run(job);

        verify(gateway, never()).deleteObject(any(), any());
        verify(gateway, never()).getObjectMetadata(any(), any());
        verify(mover, never()).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
        assertThat(finished.getObjectsDone()).isEqualTo(1);
        assertThat(finished.getBytesDone()).isEqualTo(10);
    }

    /**
     * The core of missing-key resolution: a MOVE naming explicit keys deletes each source as it copies it, so a key
     * this job already moved is genuinely gone from a retry's listing - indistinguishable from a key
     * that never existed, except for this job's own SUCCEEDED row. Without reading that row back, the
     * retry would count "a/gone.txt" as failed and finish PARTIAL despite having completed correctly.
     */
    @Test
    void aRetriedMoveWithAnExplicitKeyListReportsSuccessForAKeyThisJobAlreadyMoved() {
        TransferJob job = job(TransferMode.MOVE);
        job.setSourceKeys("[\"a/one.txt\",\"a/gone.txt\"]");
        sourceHolds(object("a/one.txt", 10));
        priorSuccesses(job, new PriorSuccess("a/gone.txt", 20, false, null));
        // Genuinely gone from the source - the earlier attempt's delete actually landed.
        when(gateway.doesObjectExist("src", "a/gone.txt")).thenReturn(false);

        TransferJob finished = runner.run(job);

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
        assertThat(finished.getObjectsFailed()).isEqualTo(0);
        assertThat(finished.getObjectsDone()).isEqualTo(2);
        assertThat(finished.getBytesDone()).isEqualTo(30);
        assertThat(finished.getErrorText()).isNull();
        // The trap: seeding a missing-key (FAILED) record for "a/gone.txt" here, the way an
        // unresolved missing key still does below, would have the next flush delete-then-replace its
        // earlier SUCCEEDED row with that FAILED one.
        assertThat(capturedObjectRecords())
                .noneMatch(record -> record.getSourceKey().equals("a/gone.txt"));
    }

    @Test
    void aGenuinelyMissingKeyIsStillFailedEvenWhenAnotherRequestedKeyHasAPriorSuccess() {
        TransferJob job = job(TransferMode.MOVE);
        job.setSourceKeys("[\"a/gone.txt\",\"a/never-existed.txt\"]");
        // Neither key is in the current listing - one because this job already moved it, the other
        // because it never existed at all. Only this job's own record tells the two apart.
        sourceHolds();
        priorSuccesses(job, new PriorSuccess("a/gone.txt", 10, false, null));
        when(gateway.doesObjectExist("src", "a/gone.txt")).thenReturn(false);

        TransferJob finished = runner.run(job);

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.PARTIAL);
        assertThat(finished.getObjectsDone()).isEqualTo(1);
        assertThat(finished.getObjectsFailed()).isEqualTo(1);
        assertThat(finished.getErrorText()).contains("a/never-existed.txt");
    }

    /**
     * Finding 2: a prefix job names no keys, so {@code EnumeratedObjects#missingKeys} is always
     * empty for it - keying the COPY branch off it, as an earlier version of this code did, meant a
     * prefix COPY retry could never find a key it had already succeeded on, however the source came
     * to vanish. Deriving {@code resolvedMissing} from the prior-success map minus what this
     * attempt's own listing actually returned fixes this for COPY the same way it already works
     * for MOVE, with no source I/O: the object is credited from its own durable row, never re-read.
     */
    @Test
    void aPrefixCopyRetryCreditsAnObjectWhoseSourceIsGoneRatherThanReportingZeroOfZero() {
        TransferJob job = job(TransferMode.COPY);
        // The source was copied and recorded by an earlier attempt, then deleted - by the user, or a
        // lifecycle rule - before this attempt's own listing ran.
        sourceHolds();
        priorSuccesses(job, new PriorSuccess("a/gone.txt", 42, false, null));

        TransferJob finished = runner.run(job);

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
        assertThat(finished.getObjectsTotal()).isEqualTo(1);
        assertThat(finished.getObjectsDone()).isEqualTo(1);
        assertThat(finished.getObjectsFailed()).isEqualTo(0);
        assertThat(finished.getBytesDone()).isEqualTo(42);
        // Credited from the row alone - no HEAD, no read, no delete of a source this job never
        // touches again.
        verify(gateway, never()).getObjectMetadata(any(), any());
        verify(gateway, never()).deleteObject(any(), any());
        verify(mover, never()).copy(any(), any(), anyBoolean(), any(), any(), any(), any());
    }

    /** The same derivation also covers a keyed COPY job - a key this job already succeeded on, that
     *  the listing genuinely no longer returns, credits the same way a prefix job's does. */
    @Test
    void aKeyedCopyRetryAlsoCreditsAKeyThisJobAlreadySucceededOn() {
        TransferJob job = job(TransferMode.COPY);
        job.setSourceKeys("[\"a/one.txt\",\"a/gone.txt\"]");
        sourceHolds(object("a/one.txt", 10));
        priorSuccesses(job, new PriorSuccess("a/gone.txt", 20, true, null));

        TransferJob finished = runner.run(job);

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
        assertThat(finished.getObjectsTotal()).isEqualTo(2);
        assertThat(finished.getObjectsDone()).isEqualTo(2);
        assertThat(finished.getObjectsFailed()).isEqualTo(0);
        assertThat(finished.getBytesDone()).isEqualTo(30);
        assertThat(finished.getServerSideBytes()).isEqualTo(20);
    }

    // --- abandonOn: which failures discard the upload, which leave it for a retry --------

    private void realMoverWithFivedMebibyteParts() {
        properties.setPartSizeBytes(5L * 1024 * 1024);
        runner = new TransferRunner(
                connections,
                clients,
                new ObjectMover(properties),
                repository,
                objects,
                uploads,
                properties,
                transactions);
    }

    private void stubStreamedMultipartFor(String sourceKey, String uploadId) {
        when(gateway.createMultipartUpload(any(), any(), any())).thenReturn(uploadId);
        when(gateway.uploadPart(any(), any(), any(), anyInt(), any())).thenReturn("etag");
        when(gateway.getObjectRange(eq("src"), eq(sourceKey), anyLong(), anyLong(), any()))
                .thenAnswer(call -> {
                    long length = (long) call.getArgument(3) - (long) call.getArgument(2) + 1;
                    return new StoredObjectContent(new ByteArrayInputStream(new byte[(int) length]), length);
                });
    }

    @Test
    void aCancelMidMultipartAbortsTheUpload() {
        realMoverWithFivedMebibyteParts();
        sourceHolds(object("a/huge.bin", 12L * 1024 * 1024));
        stubStreamedMultipartFor("a/huge.bin", "u-cancel");
        // One RUNNING per ownership check before the first part: the object loop's own, moveOne's
        // pre-copy flush, the mover's post-HEAD flush, and uploadStarted's. The cancel then lands on
        // the first part, which is what "mid-multipart" means here.
        when(repository.findOwnershipById(any()))
                .thenReturn(
                        Optional.of(new JobOwnership(TransferStatus.RUNNING, null, 0)),
                        Optional.of(new JobOwnership(TransferStatus.RUNNING, null, 0)),
                        Optional.of(new JobOwnership(TransferStatus.RUNNING, null, 0)),
                        Optional.of(new JobOwnership(TransferStatus.RUNNING, null, 0)),
                        Optional.of(new JobOwnership(TransferStatus.CANCELLING, null, 0)));

        TransferJob finished = runner.run(job(TransferMode.COPY));

        verify(gateway).abortMultipartUpload("dst", "b/huge.bin", "u-cancel");
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.CANCELLED);
    }

    @Test
    void aSourceRevisionMovedMidMultipartAbortsTheUpload() {
        realMoverWithFivedMebibyteParts();
        sourceHolds(object("a/huge.bin", 12L * 1024 * 1024));
        when(gateway.createMultipartUpload(any(), any(), any())).thenReturn("u-moved");
        when(gateway.uploadPart(any(), any(), any(), anyInt(), any())).thenReturn("etag");
        when(gateway.getObjectRange(eq("src"), eq("a/huge.bin"), anyLong(), anyLong(), any()))
                .thenAnswer(call -> {
                    long length = (long) call.getArgument(3) - (long) call.getArgument(2) + 1;
                    return new StoredObjectContent(new ByteArrayInputStream(new byte[(int) length]), length);
                })
                // The provider's own If-Match precondition rejecting the second part - this stands
                // in for the source having changed underneath the pinned first read.
                .thenThrow(StorageException.service("PreconditionFailed", 412, "ETag mismatch", null));

        TransferJob finished = runner.run(job(TransferMode.COPY));

        verify(gateway).abortMultipartUpload("dst", "b/huge.bin", "u-moved");
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.FAILED);
    }

    @Test
    void aLostClaimMidMultipartDoesNotAbortTheUpload() {
        realMoverWithFivedMebibyteParts();
        sourceHolds(object("a/huge.bin", 12L * 1024 * 1024));
        stubStreamedMultipartFor("a/huge.bin", "u-lost");
        // A different worker and attempt now own the row entirely - not merely cancelling - so a
        // later attempt is exactly what should resume this exact upload. One RUNNING per check
        // before the first part, as in the cancel case above.
        when(repository.findOwnershipById(any()))
                .thenReturn(
                        Optional.of(new JobOwnership(TransferStatus.RUNNING, null, 0)),
                        Optional.of(new JobOwnership(TransferStatus.RUNNING, null, 0)),
                        Optional.of(new JobOwnership(TransferStatus.RUNNING, null, 0)),
                        Optional.of(new JobOwnership(TransferStatus.RUNNING, null, 0)),
                        Optional.of(new JobOwnership(TransferStatus.RUNNING, "worker-2", 1)));

        TransferJob finished = runner.run(job(TransferMode.COPY));

        verify(gateway, never()).abortMultipartUpload(any(), any(), any());
        // stopped(), not finalised - the job's in-memory status (set by the job() helper) is
        // untouched.
        assertThat(finished.getStatus()).isEqualTo(TransferStatus.RUNNING);
    }

    // --- clearFinishedCheckpoints: SUCCEEDED clears a checkpoint, FAILED never does -------

    @Test
    void aFailedObjectsCheckpointSurvivesWhileASucceededObjectsIsCleared() {
        realMoverWithFivedMebibyteParts();
        sourceHolds(object("a/ok.bin", 12L * 1024 * 1024), object("a/bad.bin", 12L * 1024 * 1024));
        when(gateway.createMultipartUpload(any(), any(), any())).thenReturn("u-ok", "u-bad");
        when(gateway.uploadPart(any(), any(), any(), anyInt(), any())).thenReturn("etag");
        when(gateway.getObjectRange(eq("src"), eq("a/ok.bin"), anyLong(), anyLong(), any()))
                .thenAnswer(call -> {
                    long length = (long) call.getArgument(3) - (long) call.getArgument(2) + 1;
                    return new StoredObjectContent(new ByteArrayInputStream(new byte[(int) length]), length);
                });
        when(gateway.getObjectRange(eq("src"), eq("a/bad.bin"), anyLong(), anyLong(), any()))
                .thenAnswer(call -> {
                    long length = (long) call.getArgument(3) - (long) call.getArgument(2) + 1;
                    return new StoredObjectContent(new ByteArrayInputStream(new byte[(int) length]), length);
                })
                // A plain transient failure - not a cancel, not a moved revision - after its first
                // part landed: abandonOn leaves this upload's checkpoint alone for a later attempt.
                .thenThrow(new IllegalStateException("connection reset"));

        TransferJob finished = runner.run(job(TransferMode.COPY));

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.PARTIAL);
        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<String>> deletedKeys = ArgumentCaptor.forClass(List.class);
        verify(uploads, atLeastOnce()).deleteFinishedByJobIdAndSourceKeyIn(any(), deletedKeys.capture());
        List<String> everyKeyEverCleared =
                deletedKeys.getAllValues().stream().flatMap(List::stream).toList();
        assertThat(everyKeyEverCleared).contains("a/ok.bin").doesNotContain("a/bad.bin");
    }

    @Test
    void aSmallObjectNeverLooksUpAResumeCheckpointEvenOnARetriedJob() {
        // mover.isMultipart is unstubbed here and defaults to false, exactly as it would for a real
        // object well under the multipart threshold.
        TransferJob retried = job(TransferMode.COPY);
        retried.setAttempt(1);
        when(repository.findOwnershipById(retried.getId()))
                .thenReturn(Optional.of(new JobOwnership(TransferStatus.RUNNING, null, 1)));
        sourceHolds(object("a/small.txt", 10));

        TransferJob finished = runner.run(retried);

        assertThat(finished.getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
        ArgumentCaptor<ObjectMover.UploadCheckpoint> resumeFrom =
                ArgumentCaptor.forClass(ObjectMover.UploadCheckpoint.class);
        verify(mover).copy(any(), any(), anyBoolean(), any(), resumeFrom.capture(), any(), any());
        assertThat(resumeFrom.getValue()).isNull();
    }

    // --- abandonOpenUploads: the terminal backstop that keeps a leak from being forever ----

    @Test
    void aTerminalFinaliseAbortsWhateverUploadsAreStillCheckpointed() {
        TransferJob job = job(TransferMode.COPY);
        sourceHolds(object("a/one.txt", 10));
        when(uploads.findOpenUploads(eq(job.getId()), any()))
                .thenReturn(List.of(new OpenUpload("a/abandoned.bin", "b/abandoned.bin", "u-leftover", null)));

        runner.run(job);

        verify(gateway).abortMultipartUpload("dst", "b/abandoned.bin", "u-leftover");
        // The row stays: an abort that merely returned does not prove the upload is gone, because a
        // part already on the wire can land after it and reopen the upload. Only NoSuchUpload does.
        verify(uploads, never()).deleteByJobIdAndSourceKeyIn(any(), eq(List.of("a/abandoned.bin")));
    }

    @Test
    void aTerminalFinaliseDropsTheRowOnceTheUploadIsConfirmedGone() {
        TransferJob job = job(TransferMode.COPY);
        sourceHolds(object("a/one.txt", 10));
        when(uploads.findOpenUploads(eq(job.getId()), any()))
                .thenReturn(List.of(new OpenUpload("a/abandoned.bin", "b/abandoned.bin", "u-leftover", null)));
        Mockito.doThrow(StorageException.service("NoSuchUpload", 404, "no such upload", null))
                .when(gateway)
                .abortMultipartUpload("dst", "b/abandoned.bin", "u-leftover");

        runner.run(job);

        verify(uploads).deleteByJobIdAndSourceKeyIn(job.getId(), List.of("a/abandoned.bin"));
    }

    /**
     * Finding 3: a row can now name more than one id - the live upload plus any abandoned along the
     * way (an unconfirmed abort during {@code resumeIfPossible} or {@code abandonIfResuming}).
     * Cleanup must abort every one of them and delete the row only once every single one is
     * confirmed gone; here only the abandoned id is, so the row survives.
     */
    @Test
    void aTerminalFinaliseKeepsARowWhoseLiveIdIsNotYetConfirmedEvenWhenItsAbandonedIdIs() {
        TransferJob job = job(TransferMode.COPY);
        sourceHolds(object("a/one.txt", 10));
        when(uploads.findOpenUploads(eq(job.getId()), any()))
                .thenReturn(List.of(new OpenUpload("a/multi.bin", "b/multi.bin", "u-live", "[\"u-old\"]")));
        Mockito.doThrow(StorageException.service("NoSuchUpload", 404, "no such upload", null))
                .when(gateway)
                .abortMultipartUpload("dst", "b/multi.bin", "u-old");
        // u-live merely returns - not stubbed to throw at all - so it is not confirmed.

        runner.run(job);

        verify(gateway).abortMultipartUpload("dst", "b/multi.bin", "u-live");
        verify(gateway).abortMultipartUpload("dst", "b/multi.bin", "u-old");
        verify(uploads, never()).deleteByJobIdAndSourceKeyIn(any(), eq(List.of("a/multi.bin")));
    }

    /** The other half: once every id a row names is confirmed gone, the whole row goes - it does
     *  not matter which field originally carried which id. */
    @Test
    void aTerminalFinaliseDropsARowOnlyOnceEveryIdItNamesIsConfirmedGone() {
        TransferJob job = job(TransferMode.COPY);
        sourceHolds(object("a/one.txt", 10));
        when(uploads.findOpenUploads(eq(job.getId()), any()))
                .thenReturn(List.of(new OpenUpload("a/multi.bin", "b/multi.bin", "u-live", "[\"u-old\"]")));
        Mockito.doThrow(StorageException.service("NoSuchUpload", 404, "no such upload", null))
                .when(gateway)
                .abortMultipartUpload(eq("dst"), eq("b/multi.bin"), any());

        runner.run(job);

        verify(gateway).abortMultipartUpload("dst", "b/multi.bin", "u-live");
        verify(gateway).abortMultipartUpload("dst", "b/multi.bin", "u-old");
        verify(uploads).deleteByJobIdAndSourceKeyIn(job.getId(), List.of("a/multi.bin"));
    }

    @Test
    void aTerminalFinaliseKeepsTheRowOfAnUploadItCouldNotAbort() {
        TransferJob job = job(TransferMode.COPY);
        sourceHolds(object("a/one.txt", 10));
        when(uploads.findOpenUploads(eq(job.getId()), any()))
                .thenReturn(List.of(new OpenUpload("a/abandoned.bin", "b/abandoned.bin", "u-leftover", null)));
        Mockito.doThrow(StorageException.client(true, "503 slow down", null))
                .when(gateway)
                .abortMultipartUpload("dst", "b/abandoned.bin", "u-leftover");

        runner.run(job);

        // The job is terminal and will never come back to try again, so deleting this row would
        // throw away the last thing naming an upload that is still open and still billing - the
        // abort above failed, so nothing here is confirmed gone and the bulk delete must never run.
        // The successfully copied object's own checkpoint is cleared separately, through the
        // conditional delete clearFinishedCheckpoints uses.
        verify(uploads, never()).deleteByJobIdAndSourceKeyIn(any(), any());
        verify(uploads).deleteFinishedByJobIdAndSourceKeyIn(any(), eq(List.of("a/one.txt")));
    }

    @Test
    void aWorkerThatLostOwnershipDoesNotAbandonUploadsItNoLongerOwns() {
        TransferJob job = job(TransferMode.COPY);
        sourceHolds(object("a/one.txt", 10));
        when(repository.findOwnershipById(job.getId()))
                .thenReturn(Optional.of(new JobOwnership(TransferStatus.RUNNING, "worker-2", 1)));

        runner.run(job);

        // Cleanup reads through findOpenUploads; never reaching it is what proves abandonOpenUploads
        // did not run for a job this worker no longer owns - another attempt may still be resuming
        // exactly these uploads.
        verify(uploads, never()).findOpenUploads(any(), any());
        verify(gateway, never()).abortMultipartUpload(any(), any(), any());
    }
}
