package com.streamvessel.be.transfer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.transfer.dto.CreateTransferRequest;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class TransferServiceTest {

    private static final UUID SOURCE = UUID.randomUUID();
    private static final UUID DESTINATION = UUID.randomUUID();

    private S3ConnectionService connections;
    private TransferJobRepository repository;
    private TransferJobObjectRepository objects;
    private TransferService service;

    @BeforeEach
    void setUp() {
        connections = mock(S3ConnectionService.class);
        repository = mock(TransferJobRepository.class);
        objects = mock(TransferJobObjectRepository.class);
        when(connections.getConnection(eq(7L), any())).thenReturn(new S3ConnectionEntity());
        when(repository.save(any())).thenAnswer(call -> call.getArgument(0));
        // Default: the conditional cancel always wins the race. Tests that need to simulate a
        // worker's claim beating it there override this with a more specific stub.
        when(repository.cancelIfQueued(any(), any())).thenReturn(1);
        when(repository.cancelIfRunning(any())).thenReturn(1);
        service = new TransferService(connections, repository, objects);
    }

    private CreateTransferRequest request(List<String> keys) {
        return new CreateTransferRequest(SOURCE, "src", "a/", keys, DESTINATION, "dst", "b/", TransferMode.COPY);
    }

    private TransferJob jobWith(TransferStatus status) {
        TransferJob job = new TransferJob();
        job.setId(UUID.randomUUID());
        job.setStatus(status);
        when(repository.findByIdAndUserId(job.getId(), 7L)).thenReturn(Optional.of(job));
        return job;
    }

    @Test
    void aNewTransferStartsQueuedWithItsCountersAtZero() {
        TransferJob job = service.create(7L, request(null));

        assertThat(job.getStatus()).isEqualTo(TransferStatus.QUEUED);
        assertThat(job.getObjectsDone()).isZero();
        assertThat(job.getBytesDone()).isZero();
        assertThat(job.getAttempt()).isZero();
        assertThat(job.getCreatedAt()).isNotNull();
    }

    @Test
    void bothConnectionsAreCheckedAgainstTheCallerBeforeAnythingIsQueued() {
        when(connections.getConnection(7L, DESTINATION)).thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND));

        assertThatThrownBy(() -> service.create(7L, request(null))).isInstanceOf(ResponseStatusException.class);
        verify(repository, never()).save(any());
    }

    private static S3ConnectionEntity connectionOf(Connector connector) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setConnector(connector);
        return connection;
    }

    /** Both ends move S3 objects, so a connector that has none is refused before a job exists —
     *  not left to fail per object once a worker picks it up. */
    @ParameterizedTest
    @EnumSource(
            value = Connector.class,
            names = {"GITHUB", "AZURE"})
    void aSourceThatIsNotAnS3ConnectionIsRefusedBeforeAJobExists(Connector connector) {
        when(connections.getConnection(7L, SOURCE)).thenReturn(connectionOf(connector));

        assertThatThrownBy(() -> service.create(7L, request(null)))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining(connector.wireName());
        verify(repository, never()).save(any());
    }

    @ParameterizedTest
    @EnumSource(
            value = Connector.class,
            names = {"GITHUB", "AZURE"})
    void aDestinationThatIsNotAnS3ConnectionIsRefusedBeforeAJobExists(Connector connector) {
        when(connections.getConnection(7L, DESTINATION)).thenReturn(connectionOf(connector));

        assertThatThrownBy(() -> service.create(7L, request(null)))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining(connector.wireName());
        verify(repository, never()).save(any());
    }

    @Test
    void aKeyOutsideTheSourcePrefixIsRefused() {
        assertThatThrownBy(() -> service.create(7L, request(List.of("a/fine.txt", "elsewhere/no.txt"))))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("elsewhere/no.txt");
    }

    @Test
    void aKeyInASiblingFolderIsRefusedEvenWhenThePrefixHasNoTrailingSlash() {
        CreateTransferRequest request = new CreateTransferRequest(
                SOURCE, "src", "a", List.of("abc/file.txt"), DESTINATION, "dst", "b", TransferMode.COPY);

        assertThatThrownBy(() -> service.create(7L, request))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("abc/file.txt");
    }

    @Test
    void anEmptySourceKeysListIsRefusedRatherThanMovingNothing() {
        assertThatThrownBy(() -> service.create(7L, request(List.of()))).isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void aNullEntryInSourceKeysIsRefusedAsABadRequestRatherThanThrowingAnNpe() {
        // List.of(...) itself refuses a null element, so a plain ArrayList-backed list is needed to
        // even construct the case a caller's JSON body ({"sourceKeys": [null]}) can produce.
        assertThatThrownBy(() -> service.create(7L, request(Arrays.asList("a/fine.txt", null))))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(ex -> ((ResponseStatusException) ex).getStatusCode().value())
                .isEqualTo(400);
    }

    @Test
    void unnormalizedAndNormalizedPrefixesProduceTheSameStoredJob() {
        CreateTransferRequest unslashed =
                new CreateTransferRequest(SOURCE, "src", "a", null, DESTINATION, "dst", "b", TransferMode.COPY);
        CreateTransferRequest slashed =
                new CreateTransferRequest(SOURCE, "src", "a/", null, DESTINATION, "dst", "b/", TransferMode.COPY);

        TransferJob fromUnslashed = service.create(7L, unslashed);
        TransferJob fromSlashed = service.create(7L, slashed);

        assertThat(fromUnslashed.getSourcePrefix()).isEqualTo("a/").isEqualTo(fromSlashed.getSourcePrefix());
        assertThat(fromUnslashed.getDestinationPrefix()).isEqualTo("b/").isEqualTo(fromSlashed.getDestinationPrefix());
    }

    @Test
    void aTransferOntoItsOwnSourceIsRefused() {
        CreateTransferRequest request =
                new CreateTransferRequest(SOURCE, "src", "a/", null, SOURCE, "src", "a/", TransferMode.MOVE);

        assertThatThrownBy(() -> service.create(7L, request)).isInstanceOf(ResponseStatusException.class);
        verify(repository, never()).save(any());
    }

    @Test
    void aDestinationNestedInsideTheSourceIsRefused() {
        CreateTransferRequest request =
                new CreateTransferRequest(SOURCE, "src", "a/", null, SOURCE, "src", "a/sub/", TransferMode.MOVE);

        assertThatThrownBy(() -> service.create(7L, request)).isInstanceOf(ResponseStatusException.class);
        verify(repository, never()).save(any());
    }

    @Test
    void aSourceNestedInsideTheDestinationIsRefused() {
        // Moving data/ to the bucket root: data/data/report.csv would land on data/report.csv,
        // a key the same walk has already listed and is about to move in turn.
        CreateTransferRequest request =
                new CreateTransferRequest(SOURCE, "src", "data/", null, SOURCE, "src", "", TransferMode.MOVE);

        assertThatThrownBy(() -> service.create(7L, request)).isInstanceOf(ResponseStatusException.class);
        verify(repository, never()).save(any());
    }

    private static S3ConnectionEntity connectionOn(String accessKey, String serviceEndpoint) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setAccessKey(accessKey);
        connection.setServiceEndpoint(serviceEndpoint);
        return connection;
    }

    @Test
    void aMoveBetweenTwoConnectionRowsSharingTheSameBackendWithOverlappingPrefixesIsRefused() {
        // Two different connection ids, same endpoint and bucket: one physical bucket. An id-only
        // check would see two distinct connections and never apply the overlap test at all.
        when(connections.getConnection(7L, SOURCE)).thenReturn(connectionOn("AKIAEXAMPLE", "https://s3.example.com"));
        when(connections.getConnection(7L, DESTINATION))
                .thenReturn(connectionOn("AKIAEXAMPLE", "https://s3.example.com"));
        CreateTransferRequest request =
                new CreateTransferRequest(SOURCE, "src", "a/", null, DESTINATION, "src", "a/sub/", TransferMode.MOVE);

        assertThatThrownBy(() -> service.create(7L, request)).isInstanceOf(ResponseStatusException.class);
        verify(repository, never()).save(any());
    }

    @Test
    void endpointCaseAndATrailingSlashDoNotHideASharedBackend() {
        when(connections.getConnection(7L, SOURCE)).thenReturn(connectionOn("AKIAEXAMPLE", "HTTPS://S3.Example.com/"));
        when(connections.getConnection(7L, DESTINATION)).thenReturn(connectionOn("AKIAEXAMPLE", "s3.example.com"));
        CreateTransferRequest request =
                new CreateTransferRequest(SOURCE, "src", "a/", null, DESTINATION, "src", "a/sub/", TransferMode.MOVE);

        assertThatThrownBy(() -> service.create(7L, request)).isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void differentAccessKeysReachingTheSameBucketAndEndpointAreStillTheSameBackend() {
        // Credentials do not identify a backend: several IAM keys routinely reach the same bucket,
        // and an S3-compatible endpoint can expose one bucket namespace to many different
        // credentials. An access-key comparison would miss exactly this pair.
        when(connections.getConnection(7L, SOURCE)).thenReturn(connectionOn("AKIAONE", "s3.example.com"));
        when(connections.getConnection(7L, DESTINATION)).thenReturn(connectionOn("AKIATWO", "s3.example.com"));
        CreateTransferRequest request =
                new CreateTransferRequest(SOURCE, "src", "a/", null, DESTINATION, "src", "a/sub/", TransferMode.MOVE);

        assertThatThrownBy(() -> service.create(7L, request)).isInstanceOf(ResponseStatusException.class);
        verify(repository, never()).save(any());
    }

    @Test
    void cancellingARunningJobAsksTheWorkerRatherThanKillingIt() {
        TransferJob running = jobWith(TransferStatus.RUNNING);
        TransferJob afterCancel = new TransferJob();
        afterCancel.setId(running.getId());
        afterCancel.setStatus(TransferStatus.CANCELLING);
        // The conditional update succeeds; the re-read after it sees what a real SELECT would show
        // once that UPDATE has committed.
        when(repository.findByIdAndUserId(running.getId(), 7L))
                .thenReturn(Optional.of(running), Optional.of(afterCancel));

        assertThat(service.cancel(7L, running.getId()).getStatus()).isEqualTo(TransferStatus.CANCELLING);
    }

    @Test
    void cancellingARunningJobDoesNotClobberProgressTheRunnerHasSinceRecorded() {
        TransferJob running = jobWith(TransferStatus.RUNNING);
        running.setObjectsDone(5);
        running.setBytesDone(500);
        // TransferRunner's own recordProgress flush landing between our read and our write: the
        // row a second read finds has moved on further than the stale copy this test started with.
        TransferJob advanced = new TransferJob();
        advanced.setId(running.getId());
        advanced.setStatus(TransferStatus.CANCELLING);
        advanced.setObjectsDone(10);
        advanced.setBytesDone(1000);
        when(repository.findByIdAndUserId(running.getId(), 7L)).thenReturn(Optional.of(running), Optional.of(advanced));

        TransferJob result = service.cancel(7L, running.getId());

        assertThat(result.getStatus()).isEqualTo(TransferStatus.CANCELLING);
        assertThat(result.getObjectsDone()).isEqualTo(10);
        assertThat(result.getBytesDone()).isEqualTo(1000);
        verify(repository, never()).save(any());
    }

    @Test
    void cancellingAJobNoWorkerHasTouchedFinishesItOutright() {
        TransferJob queued = jobWith(TransferStatus.QUEUED);

        TransferJob cancelled = service.cancel(7L, queued.getId());

        assertThat(cancelled.getStatus()).isEqualTo(TransferStatus.CANCELLED);
        assertThat(cancelled.getFinishedAt()).isNotNull();
    }

    @Test
    void cancellingAJobThatAlreadyFinishedChangesNothing() {
        TransferJob done = jobWith(TransferStatus.SUCCEEDED);

        assertThat(service.cancel(7L, done.getId()).getStatus()).isEqualTo(TransferStatus.SUCCEEDED);
    }

    @Test
    void aCancelThatLosesTheRaceToAClaimEndsAsCancellingRatherThanVanishing() {
        TransferJob queued = jobWith(TransferStatus.QUEUED);
        TransferJob claimedByWorker = new TransferJob();
        claimedByWorker.setId(queued.getId());
        claimedByWorker.setStatus(TransferStatus.RUNNING);
        TransferJob nowCancelling = new TransferJob();
        nowCancelling.setId(queued.getId());
        nowCancelling.setStatus(TransferStatus.CANCELLING);
        // The conditional update finds the row already moved on to RUNNING; the running branch's
        // own conditional update then succeeds, and its re-read sees what that commit left behind.
        when(repository.cancelIfQueued(eq(queued.getId()), any())).thenReturn(0);
        when(repository.findByIdAndUserId(queued.getId(), 7L))
                .thenReturn(Optional.of(queued), Optional.of(claimedByWorker), Optional.of(nowCancelling));

        TransferJob result = service.cancel(7L, queued.getId());

        assertThat(result.getStatus()).isEqualTo(TransferStatus.CANCELLING);
    }

    @Test
    void anotherUsersJobIsNotFound() {
        UUID id = UUID.randomUUID();
        when(repository.findByIdAndUserId(id, 7L)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.get(7L, id)).isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void listingObjectsOnAnotherUsersJobIsNotFoundBeforeTheObjectTableIsEverQueried() {
        UUID id = UUID.randomUUID();
        when(repository.findByIdAndUserId(id, 7L)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.listObjects(7L, id, null, PageRequest.of(0, 10)))
                .isInstanceOf(ResponseStatusException.class);
        verifyNoInteractions(objects);
    }

    @Test
    void listingObjectsWithNoOutcomeFilterListsEveryRowForTheJob() {
        TransferJob job = jobWith(TransferStatus.PARTIAL);
        Pageable pageable = PageRequest.of(0, 10);
        Page<TransferJobObject> page = new PageImpl<>(List.of(new TransferJobObject()));
        when(objects.findByJobId(job.getId(), pageable)).thenReturn(page);

        assertThat(service.listObjects(7L, job.getId(), null, pageable)).isSameAs(page);
        verify(objects, never()).findByJobIdAndOutcome(any(), any(), any());
    }

    @Test
    void listingObjectsFilteredByOutcomeAsksTheOutcomeSpecificQuery() {
        TransferJob job = jobWith(TransferStatus.PARTIAL);
        Pageable pageable = PageRequest.of(0, 10);
        Page<TransferJobObject> page = new PageImpl<>(List.of(new TransferJobObject()));
        when(objects.findByJobIdAndOutcome(job.getId(), TransferObjectOutcome.FAILED, pageable))
                .thenReturn(page);

        assertThat(service.listObjects(7L, job.getId(), TransferObjectOutcome.FAILED, pageable))
                .isSameAs(page);
        verify(objects, never()).findByJobId(any(), any());
    }
}
