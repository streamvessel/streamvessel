package com.streamvessel.be.transfer;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.model.PrefixCopy;
import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Function;
import java.util.function.IntSupplier;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.DataAccessException;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;

/**
 * Runs one job to a terminal status. Credentials are resolved from the job's userId through
 * {@link S3ConnectionService}, never from a SecurityContext — the worker has none. The gateway comes
 * from {@link S3ClientProvider}, so a scoped connection narrows this transfer exactly as it narrows
 * a request.
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class TransferRunner {

    private static final ObjectMapper JSON = new ObjectMapper();

    /**
     * Time, not a count of objects: checking per object is wasted work on a job of many small ones,
     * and a count makes a cancel wait hours on a few huge ones.
     */
    private static final Duration CANCEL_CHECK_INTERVAL = Duration.ofSeconds(2);

    /** S3's own page-size ceiling for {@code ListObjectsV2}. */
    private static final int ENUMERATION_PAGE_SIZE = 1000;

    /**
     * Checked as pages accumulate, so a prefix with millions of objects fails fast instead of
     * filling the heap before a byte has moved.
     */
    private static final int MAX_ENUMERATED_OBJECTS = 100_000;

    /**
     * Flush trigger by row count, beside the time gate. {@code deleteByJobIdAndSourceKeyIn} binds
     * one parameter per pending key and PostgreSQL refuses a statement with more than 65,535, which
     * many small objects can reach before the time gate is due. Every path that grows the batch
     * must check it.
     */
    private static final int MAX_PENDING_OBJECTS = 1_000;

    private final S3ConnectionService connections;
    private final S3ClientProvider clients;
    private final ObjectMover mover;
    private final TransferJobRepository repository;
    private final TransferJobObjectRepository objects;
    private final TransferJobObjectUploadRepository uploads;
    private final TransferProperties properties;
    private final TransactionTemplate transactions;

    /**
     * The one place this class builds a gateway. {@code clients.getStorageGateway(connection,
     * bucket)} would silently use {@link S3ClientProvider.ClientTimeouts#API}, which is too short
     * for a multipart part or a large {@code copyObject}.
     */
    private StorageGateway workerGateway(S3ConnectionEntity connection, String bucket) {
        return clients.getStorageGateway(
                connection,
                bucket,
                new S3ClientProvider.ClientTimeouts(properties.apiCallTimeout(), properties.apiCallAttemptTimeout()));
    }

    public TransferJob run(TransferJob job) {
        try {
            S3ConnectionEntity sourceConnection =
                    connections.getConnection(job.getUserId(), job.getSourceConnectionId());
            boolean sameConnection = job.getSourceConnectionId().equals(job.getDestinationConnectionId());

            StorageGateway source = workerGateway(sourceConnection, job.getSourceBucket());
            StorageGateway destination = sameConnection
                    ? source
                    : workerGateway(
                            connections.getConnection(job.getUserId(), job.getDestinationConnectionId()),
                            job.getDestinationBucket());

            if (job.getMode() == TransferMode.MOVE) {
                refuseUndeletableMove(job, source);
            }

            EnumeratedObjects enumerated = enumerate(job, source);
            // Must run before anything writes transfer_job_objects: a flush replaces the very
            // SUCCEEDED rows this looks for, and a key this job already moved would then be
            // reported missing.
            Map<String, PriorSuccess> priorSuccesses = priorSuccesses(job);
            // One query per run, not one per object.
            Map<String, StoredCheckpoint> checkpoints = checkpointsByKey(job);
            // Keys an earlier attempt finished that the listing no longer returns. Taken from the
            // prior successes, not from missingKeys, which only a job with a key list fills.
            Set<String> enumeratedKeys =
                    enumerated.objects().stream().map(S3ObjectBrief::getKey).collect(Collectors.toSet());
            List<PriorSuccess> resolvedMissing = priorSuccesses.values().stream()
                    .filter(prior -> !enumeratedKeys.contains(prior.sourceKey()))
                    .toList();
            List<String> trulyMissingKeys = enumerated.missingKeys().stream()
                    .filter(key -> !priorSuccesses.containsKey(key))
                    .toList();
            recordTotals(job, enumerated, trulyMissingKeys, resolvedMissing);

            PrefixCopy prefixCopy = new PrefixCopy(
                    job.getSourceBucket(),
                    job.getSourcePrefix(),
                    job.getDestinationBucket(),
                    job.getDestinationPrefix(),
                    job.getMode() == TransferMode.MOVE);
            return moveAll(
                    job,
                    enumerated.objects(),
                    trulyMissingKeys,
                    resolvedMissing,
                    priorSuccesses,
                    checkpoints,
                    source,
                    destination,
                    sameConnection,
                    prefixCopy);
        } catch (TransferCancelledException cancelled) {
            return finalise(job, TransferStatus.CANCELLED, null, new ArrayList<>());
        } catch (LostOwnershipException lost) {
            return stopped(job);
        } catch (RuntimeException failure) {
            log.warn("Transfer {} failed before it could move anything", job.getId(), failure);
            return finalise(job, TransferStatus.FAILED, failure.getMessage(), new ArrayList<>());
        }
    }

    /**
     * MOVE needs permission to delete as well as write. Checked up front, because otherwise the
     * whole prefix is copied before every delete fails.
     */
    private void refuseUndeletableMove(TransferJob job, StorageGateway source) {
        if (source.permissionAt(job.getSourceBucket(), job.getSourcePrefix()) != SharePermission.FULL) {
            throw new IllegalStateException(
                    "this connection may not delete under " + job.getSourcePrefix() + ", so it cannot move");
        }
    }

    /**
     * Walks the listing page by page and filters it by the key list, if there is one.
     *
     * Each page boundary writes a heartbeat, because a long listing can outlast {@code
     * heartbeatTimeout} and every attempt starts it again from the first page. That heartbeat also
     * keeps the reaper from settling a {@code CANCELLING} job, so a pending cancel is checked here
     * too.
     *
     * A requested key the listing never returned is reported in {@link
     * EnumeratedObjects#missingKeys}, so a job that moved three of five files cannot read as fully
     * done.
     */
    private EnumeratedObjects enumerate(TransferJob job, StorageGateway source) {
        List<S3ObjectBrief> found = new ArrayList<>();
        TimeGate heartbeatGate =
                new TimeGate(properties.getHeartbeatTimeout().dividedBy(TransferProperties.HEARTBEAT_FRACTION));
        TimeGate cancelGate = new TimeGate(CANCEL_CHECK_INTERVAL);
        String token = null;
        do {
            ObjectPage page =
                    source.listPage(job.getSourceBucket(), job.getSourcePrefix(), null, ENUMERATION_PAGE_SIZE, token);
            found.addAll(page.objects());
            if (found.size() > MAX_ENUMERATED_OBJECTS) {
                throw new IllegalStateException("the source prefix has more than " + MAX_ENUMERATED_OBJECTS
                        + " objects; transfers this large are not supported yet");
            }
            token = page.nextContinuationToken();
            // Not on the last page: the caller writes the same totals as soon as this returns.
            if (token != null) {
                if (heartbeatGate.due()) {
                    requireWriteSucceeded(job, writeTotals(job, found.size(), bytesOf(found)));
                }
                if (cancelGate.due()) {
                    requireContinuing(job);
                }
            }
        } while (token != null);

        if (job.getSourceKeys() == null) {
            return new EnumeratedObjects(found, List.of());
        }
        Set<String> wanted = new HashSet<>(JSON.readValue(job.getSourceKeys(), new TypeReference<List<String>>() {}));
        Set<String> foundKeys = found.stream().map(S3ObjectBrief::getKey).collect(Collectors.toSet());
        List<String> missing =
                wanted.stream().filter(key -> !foundKeys.contains(key)).sorted().toList();
        List<S3ObjectBrief> matched = found.stream()
                .filter(object -> wanted.contains(object.getKey()))
                .toList();
        return new EnumeratedObjects(matched, missing);
    }

    /** The objects to move, and any requested key the listing never returned. */
    private record EnumeratedObjects(List<S3ObjectBrief> objects, List<String> missingKeys) {}

    /**
     * The source keys this job itself already recorded as {@link TransferObjectOutcome#SUCCEEDED}:
     * the only evidence a retry trusts to skip a copy or to explain a key the listing no longer
     * returns.
     */
    private Map<String, PriorSuccess> priorSuccesses(TransferJob job) {
        return objects.findSucceededByJobId(job.getId()).stream()
                .collect(Collectors.toMap(PriorSuccess::sourceKey, Function.identity()));
    }

    /**
     * Writes this attempt's totals and clears what an earlier attempt counted, since every attempt
     * recounts from scratch.
     *
     * {@code resolvedMissing} are keys an earlier attempt finished that are no longer listed. COPY
     * credits them here. MOVE does not: its row is written before its delete, so {@link #moveAll}
     * must first look at the source.
     */
    private void recordTotals(
            TransferJob job,
            EnumeratedObjects enumerated,
            List<String> trulyMissingKeys,
            List<PriorSuccess> resolvedMissing) {
        List<S3ObjectBrief> objects = enumerated.objects();
        long resolvedBytes =
                resolvedMissing.stream().mapToLong(PriorSuccess::bytes).sum();
        long objectsTotal = objects.size() + trulyMissingKeys.size() + resolvedMissing.size();
        requireWriteSucceeded(job, writeTotals(job, objectsTotal, bytesOf(objects) + resolvedBytes));

        if (job.getMode() != TransferMode.MOVE) {
            job.setObjectsDone(resolvedMissing.size());
            job.setBytesDone(resolvedBytes);
            job.setServerSideBytes(resolvedMissing.stream()
                    .filter(prior -> Boolean.TRUE.equals(prior.serverSide()))
                    .mapToLong(PriorSuccess::bytes)
                    .sum());
        }

        if (!trulyMissingKeys.isEmpty()) {
            job.setObjectsFailed(trulyMissingKeys.size());
            job.setErrorText("requested key does not exist: " + trulyMissingKeys.get(0));
        }
    }

    /**
     * A targeted, fenced update for the same reasons as {@link #flushProgress}.
     *
     * @return rows updated: 0 means this worker no longer owns the job, or the job is no longer
     *     RUNNING
     */
    private int writeTotals(TransferJob job, long objectsTotal, long bytesTotal) {
        job.setObjectsTotal(objectsTotal);
        job.setBytesTotal(bytesTotal);
        job.setObjectsDone(0);
        job.setObjectsFailed(0);
        job.setBytesDone(0);
        job.setServerSideBytes(0);
        job.setErrorText(null);
        Instant now = Instant.now();
        job.setHeartbeatAt(now);
        return repository.recordTotals(job.getId(), job.getWorkerId(), job.getAttempt(), objectsTotal, bytesTotal, now);
    }

    private static long bytesOf(List<S3ObjectBrief> objects) {
        return objects.stream().mapToLong(TransferRunner::sizeOf).sum();
    }

    /**
     * @param sourceRevision what a later attempt compares the source against before finishing this
     *     MOVE's delete; {@code null} for COPY, which deletes nothing
     */
    private static TransferJobObject succeededRecord(
            TransferJob job, ObjectCopy copy, boolean serverSide, ObjectMeta sourceRevision) {
        TransferJobObject record = new TransferJobObject();
        record.setJobId(job.getId());
        record.setSourceKey(copy.sourceKey());
        record.setDestinationKey(copy.destinationKey());
        record.setOutcome(TransferObjectOutcome.SUCCEEDED);
        record.setBytes(copy.size());
        record.setServerSide(serverSide);
        record.setSourceRevision(sourceRevision == null ? null : serializeRevision(sourceRevision));
        record.setFinishedAt(Instant.now());
        return record;
    }

    /** The one header {@link ObjectMeta#lastModified()} needs back as a {@code Date}. */
    private static final String LAST_MODIFIED = "Last-Modified";

    /**
     * Headers as strings, because JSON cannot tell a stored {@code Long} from a stored string on
     * the way back and {@link #sameRevision} compares with {@code equals}. {@code Last-Modified} is
     * held as epoch millis.
     */
    private record StoredRevision(Map<String, String> rawMetadata, Map<String, String> userMetadata) {}

    /** Package-private so tests build a stored revision in this exact format. */
    static String serializeRevision(ObjectMeta meta) {
        return JSON.writeValueAsString(
                new StoredRevision(stringifyRawMetadata(meta.rawMetadata()), meta.userMetadata()));
    }

    /**
     * Applied to the stored revision and to a fresh HEAD alike, so {@link #sameRevision} can
     * compare them.
     */
    private static Map<String, String> stringifyRawMetadata(Map<String, Object> rawMetadata) {
        Map<String, String> stringified = new java.util.LinkedHashMap<>();
        rawMetadata.forEach((key, value) -> {
            if (value == null) {
                stringified.put(key, null);
            } else if (LAST_MODIFIED.equals(key) && value instanceof java.util.Date date) {
                stringified.put(key, String.valueOf(date.getTime()));
            } else {
                stringified.put(key, String.valueOf(value));
            }
        });
        return stringified;
    }

    /**
     * Turns {@code Last-Modified} back into a {@code Date}. A value that does not parse stays a
     * string, which {@link ObjectMeta#lastModified()} reads as absent.
     */
    private static Map<String, Object> widenForComparison(Map<String, String> stringified) {
        Map<String, Object> widened = new java.util.LinkedHashMap<>();
        stringified.forEach((key, value) -> widened.put(key, LAST_MODIFIED.equals(key) ? asDate(value) : value));
        return widened;
    }

    private static Object asDate(String epochMillis) {
        if (epochMillis == null) {
            return null;
        }
        try {
            return new java.util.Date(Long.parseLong(epochMillis));
        } catch (NumberFormatException notEpochMillis) {
            return epochMillis;
        }
    }

    /** Storage class is left out: {@link #sameRevision} does not look at it. */
    private static ObjectMeta decodeRevision(String sourceRevision) {
        StoredRevision stored = JSON.readValue(sourceRevision, StoredRevision.class);
        return new ObjectMeta(widenForComparison(stored.rawMetadata()), stored.userMetadata(), null);
    }

    private static TransferJobObject failedRecord(
            TransferJob job, String sourceKey, String destinationKey, long bytes, String reason) {
        TransferJobObject record = new TransferJobObject();
        record.setJobId(job.getId());
        record.setSourceKey(sourceKey);
        record.setDestinationKey(destinationKey);
        record.setOutcome(TransferObjectOutcome.FAILED);
        record.setBytes(bytes);
        record.setErrorText(reason);
        record.setFinishedAt(Instant.now());
        return record;
    }

    /**
     * Leaves {@code finishedAt} for {@link #flushBatch} to stamp. A missing key is known before
     * anything moves, so a time set here would sort it below every later outcome.
     */
    private static TransferJobObject missingKeyRecord(TransferJob job, String sourceKey, String destinationKey) {
        TransferJobObject record = new TransferJobObject();
        record.setJobId(job.getId());
        record.setSourceKey(sourceKey);
        record.setDestinationKey(destinationKey);
        record.setOutcome(TransferObjectOutcome.FAILED);
        record.setBytes(0);
        record.setErrorText("requested key does not exist");
        return record;
    }

    /**
     * Writes the pending object rows and the caller's fenced job-row write in one transaction, so a
     * worker that lost the job leaves no object rows behind. Rows are deleted by key and inserted
     * again, which lets a retried object's row replace its earlier one.
     *
     * Recording what happened must not change what happened. When the object rows fail to write,
     * the failure is logged, {@code pending} is kept for the next flush, and the fenced write still
     * runs on its own.
     *
     * @return rows the fenced write affected; 0 means the whole batch, object rows included, rolled
     *     back
     */
    private int flushBatch(TransferJob job, List<TransferJobObject> pending, IntSupplier fencedWrite) {
        try {
            return writeRecordsWithFence(job, pending, fencedWrite);
        } catch (DataAccessException bookkeepingFailure) {
            log.warn(
                    "Transfer {} could not record {} pending object row(s); retrying at the next flush",
                    job.getId(),
                    pending.size(),
                    bookkeepingFailure);
            // Ids assigned before the failure would send the next attempt down merge() instead of
            // persist().
            pending.forEach(record -> record.setId(null));
            return transactions.execute(txStatus -> {
                int updated = fencedWrite.getAsInt();
                if (updated == 0) {
                    txStatus.setRollbackOnly();
                }
                return updated;
            });
        }
    }

    /** Lets a failed write reach the caller, for one that needs the row to exist before it goes on. */
    private int writeRecordsWithFence(TransferJob job, List<TransferJobObject> pending, IntSupplier fencedWrite) {
        int rows = transactions.execute(txStatus -> {
            if (!pending.isEmpty()) {
                stampPending(pending);
                objects.deleteByJobIdAndSourceKeyIn(
                        job.getId(),
                        pending.stream().map(TransferJobObject::getSourceKey).toList());
                objects.saveAll(pending);
                clearFinishedCheckpoints(job, pending);
            }
            int updated = fencedWrite.getAsInt();
            if (updated == 0) {
                txStatus.setRollbackOnly();
            }
            return updated;
        });
        if (rows > 0) {
            pending.clear();
        } else {
            // The rollback does not clear the ids Hibernate assigned. Left set, the next saveAll
            // would take the merge() branch and add a SELECT per row.
            pending.forEach(record -> record.setId(null));
        }
        return rows;
    }

    /** Stamps each {@link #missingKeyRecord} with the time it is written. */
    private static void stampPending(List<TransferJobObject> pending) {
        Instant now = Instant.now();
        for (TransferJobObject record : pending) {
            if (record.getFinishedAt() == null) {
                record.setFinishedAt(now);
            }
        }
    }

    /**
     * Drops the checkpoints of objects that finished. A failed object keeps its own, for a later
     * attempt to resume from.
     */
    private void clearFinishedCheckpoints(TransferJob job, List<TransferJobObject> pending) {
        List<String> finished = pending.stream()
                .filter(record -> record.getOutcome() == TransferObjectOutcome.SUCCEEDED)
                .map(TransferJobObject::getSourceKey)
                .toList();
        if (!finished.isEmpty()) {
            // Keeps a row that still names an abandoned upload not confirmed gone, or nothing would
            // ever abort that upload again. abandonOpenUploads takes it once the job is terminal.
            uploads.deleteFinishedByJobIdAndSourceKeyIn(job.getId(), finished);
        }
    }

    private static String serializeParts(List<MultipartPart> parts) {
        return JSON.writeValueAsString(parts);
    }

    private static List<MultipartPart> deserializeParts(String parts) {
        return JSON.readValue(parts, new TypeReference<List<MultipartPart>>() {});
    }

    private static String serializeAttributes(ObjectAttributes attributes) {
        return JSON.writeValueAsString(attributes);
    }

    private static ObjectAttributes deserializeAttributes(String attributes) {
        return JSON.readValue(attributes, ObjectAttributes.class);
    }

    private static String serializeIds(List<String> ids) {
        return JSON.writeValueAsString(ids);
    }

    /** Null on a row written before the column existed. */
    private static List<String> deserializeIds(String ids) {
        return ids == null ? List.of() : JSON.readValue(ids, new TypeReference<List<String>>() {});
    }

    /** One query per run, not one per object. */
    private Map<String, StoredCheckpoint> checkpointsByKey(TransferJob job) {
        return uploads.findCheckpoints(job.getId()).stream()
                .collect(Collectors.toMap(StoredCheckpoint::sourceKey, Function.identity()));
    }

    /** The still-open upload an earlier attempt left for this key, or {@code null} to start fresh. */
    private ObjectMover.UploadCheckpoint checkpointFor(String sourceKey, Map<String, StoredCheckpoint> checkpoints) {
        StoredCheckpoint stored = checkpoints.get(sourceKey);
        return stored == null ? null : toCheckpoint(stored);
    }

    private static ObjectMover.UploadCheckpoint toCheckpoint(StoredCheckpoint stored) {
        // No parts: ObjectMover takes them from the provider's ListParts, which cannot lag behind
        // what landed.
        return new ObjectMover.UploadCheckpoint(
                stored.uploadId(),
                stored.partSize(),
                stored.expectedEtag(),
                deserializeAttributes(stored.attributes()),
                List.of(),
                deserializeIds(stored.abandonedUploadIds()));
    }

    /**
     * Records one object's multipart upload as {@link ObjectMover} drives it. Written after every
     * part, and fenced by {@link #flushProgress}, so a worker that lost its claim stops before the
     * next part.
     */
    private final class RunnerCheckpoint implements ObjectMover.MultipartCheckpoint {
        private final TransferJob job;
        private final String sourceKey;
        private final String destinationKey;
        private final TimeGate heartbeatGate;
        private final List<TransferJobObject> pending;
        private final List<MultipartPart> parts = new ArrayList<>();
        private String uploadId;
        private long partSize;
        private String expectedETag;
        private ObjectAttributes attributes;
        private List<String> abandonedUploadIds;

        RunnerCheckpoint(
                TransferJob job,
                String sourceKey,
                String destinationKey,
                ObjectMover.UploadCheckpoint existing,
                TimeGate heartbeatGate,
                List<TransferJobObject> pending) {
            this.job = job;
            this.sourceKey = sourceKey;
            this.destinationKey = destinationKey;
            this.heartbeatGate = heartbeatGate;
            this.pending = pending;
            this.abandonedUploadIds = new ArrayList<>();
            // Not its parts: uploadStarted or resumed always supplies those next.
            if (existing != null) {
                this.uploadId = existing.uploadId();
                this.partSize = existing.partSize();
                this.expectedETag = existing.expectedETag();
                this.attributes = existing.attributes();
                this.abandonedUploadIds = new ArrayList<>(existing.abandonedUploadIds());
            }
        }

        @Override
        public void uploadStarted(
                String uploadId,
                long partSize,
                String expectedETag,
                ObjectAttributes attributes,
                List<String> abandonedUploadIds) {
            // createMultipartUpload just blocked, so the claim may be gone.
            requireContinuing(job);
            this.uploadId = uploadId;
            this.partSize = partSize;
            this.expectedETag = expectedETag;
            this.attributes = attributes;
            this.abandonedUploadIds = new ArrayList<>(abandonedUploadIds);
            this.parts.clear();
            // Durable, unlike a part's own checkpoint: nothing else records which upload this is.
            requireWriteSucceeded(job, writeCheckpoint(true));
        }

        @Override
        public void abandonedWithoutReplacement(String uploadId) {
            requireContinuing(job);
            if (!this.abandonedUploadIds.contains(uploadId)) {
                this.abandonedUploadIds.add(uploadId);
            }
            // Durable for the same reason: nothing else records that this upload still has to be
            // aborted.
            requireWriteSucceeded(job, writeCheckpoint(true));
        }

        @Override
        public void resumed(List<MultipartPart> confirmedParts) {
            requireContinuing(job);
            this.parts.clear();
            this.parts.addAll(confirmedParts);
            requireWriteSucceeded(job, writeCheckpoint());
        }

        @Override
        public void blockingCallFinished() {
            // Not gated: calls that are each within their timeout can together outlast the
            // heartbeat.
            requireContinuing(job);
            requireWriteSucceeded(job, flushProgress(job));
        }

        @Override
        public void partCompleted(MultipartPart part) {
            // On every part, not gated: the only place a cancel or a lost claim is noticed inside
            // one huge object.
            requireContinuing(job);
            parts.add(part);
            requireWriteSucceeded(job, writeCheckpoint());
            if (heartbeatGate.due()) {
                requireWriteSucceeded(job, flushBatch(job, pending, () -> flushProgress(job)));
            }
        }

        @Override
        public boolean abandonOn(RuntimeException failure) {
            return failure instanceof TransferCancelledException
                    || (failure instanceof StorageException storageFailure && storageFailure.isPreconditionFailed());
        }

        /**
         * A database failure here is logged, not thrown: the part did land, and recording it must
         * not fail the object. {@link #flushProgress} still runs, so the ownership check stays
         * real.
         */
        private int writeCheckpoint() {
            return writeCheckpoint(false);
        }

        private int writeCheckpoint(boolean mustBeDurable) {
            TransferJobObjectUpload row = new TransferJobObjectUpload();
            row.setJobId(job.getId());
            row.setSourceKey(sourceKey);
            row.setDestinationKey(destinationKey);
            row.setUploadId(uploadId);
            row.setPartSize(partSize);
            row.setExpectedEtag(expectedETag);
            row.setAttributes(serializeAttributes(attributes));
            row.setParts(serializeParts(parts));
            row.setAbandonedUploadIds(serializeIds(abandonedUploadIds));
            row.setUpdatedAt(Instant.now());
            try {
                return transactions.execute(txStatus -> {
                    uploads.deleteByJobIdAndSourceKey(job.getId(), sourceKey);
                    uploads.save(row);
                    int updated = flushProgress(job);
                    if (updated == 0) {
                        txStatus.setRollbackOnly();
                    }
                    return updated;
                });
            } catch (DataAccessException bookkeepingFailure) {
                if (mustBeDurable) {
                    // Going on would upload parts under an upload no row names, and cleanup aborts
                    // only what a row names, so they would be billed until removed by hand.
                    throw bookkeepingFailure;
                }
                log.warn(
                        "Transfer {} could not durably checkpoint {}; the part still landed, continuing without a record of it",
                        job.getId(),
                        sourceKey,
                        bookkeepingFailure);
                return flushProgress(job);
            }
        }
    }

    private TransferJob moveAll(
            TransferJob job,
            List<S3ObjectBrief> objects,
            List<String> missingKeys,
            List<PriorSuccess> resolvedMissing,
            Map<String, PriorSuccess> priorSuccesses,
            Map<String, StoredCheckpoint> checkpoints,
            StorageGateway source,
            StorageGateway destination,
            boolean sameConnection,
            PrefixCopy prefixCopy) {
        // Starts from recordTotals' error: a missing key is the first failure. missingKeys holds
        // only keys this job never moved, so no SUCCEEDED row is replaced below.
        String firstError = job.getErrorText();
        // A missing key gets a row, like any other failure, so its owner can read the reason.
        List<TransferJobObject> pending = new ArrayList<>();
        for (String missingKey : missingKeys) {
            pending.add(missingKeyRecord(job, missingKey, prefixCopy.destinationKeyFor(missingKey)));
            if (pending.size() >= MAX_PENDING_OBJECTS) {
                requireWriteSucceeded(job, flushBatch(job, pending, () -> flushProgress(job)));
            }
        }
        TimeGate cancelGate = new TimeGate(CANCEL_CHECK_INTERVAL);
        TimeGate heartbeatGate =
                new TimeGate(properties.getHeartbeatTimeout().dividedBy(TransferProperties.HEARTBEAT_FRACTION));
        boolean move = job.getMode() == TransferMode.MOVE;

        // Only MOVE: its row proves the copy, not the delete that follows it. recordTotals already
        // credited COPY's.
        if (move) {
            for (PriorSuccess prior : resolvedMissing) {
                if (cancelGate.due()) {
                    TransferJob stoppedOrCancelled = cancelCheck(job, firstError, pending);
                    if (stoppedOrCancelled != null) {
                        return stoppedOrCancelled;
                    }
                }
                try {
                    resumeInterruptedDelete(job, prior.sourceKey(), prior.bytes(), prior, source);
                } catch (TransferCancelledException cancelled) {
                    return finalise(job, TransferStatus.CANCELLED, firstError, pending);
                } catch (LostOwnershipException lost) {
                    return stopped(job);
                } catch (SourceUnfitForDeleteException unfit) {
                    job.setObjectsFailed(job.getObjectsFailed() + 1);
                    pending.add(failedRecord(
                            job,
                            prior.sourceKey(),
                            prefixCopy.destinationKeyFor(prior.sourceKey()),
                            prior.bytes(),
                            unfit.getMessage()));
                    if (firstError == null) {
                        firstError = unfit.getMessage();
                    }
                    log.warn("Transfer {} refused to finish moving {}", job.getId(), prior.sourceKey(), unfit);
                } catch (RuntimeException failure) {
                    // No failure record: this proved nothing about the object, and its SUCCEEDED
                    // row is the only evidence that it moved.
                    job.setObjectsFailed(job.getObjectsFailed() + 1);
                    if (firstError == null) {
                        firstError = failure.getMessage();
                    }
                    log.warn("Transfer {} could not finish moving {}", job.getId(), prior.sourceKey(), failure);
                }
                TransferJob flushed = flushIfDue(job, heartbeatGate, firstError, pending);
                if (flushed != null) {
                    return flushed;
                }
            }
        }

        for (S3ObjectBrief object : objects) {
            if (cancelGate.due()) {
                TransferJob stoppedOrCancelled = cancelCheck(job, firstError, pending);
                if (stoppedOrCancelled != null) {
                    return stoppedOrCancelled;
                }
            }
            PriorSuccess prior = priorSuccesses.get(object.getKey());
            try {
                if (prior != null) {
                    if (move) {
                        resumeInterruptedDelete(job, object.getKey(), sizeOf(object), prior, source);
                    } else {
                        skipAlreadyMoved(job, object, prior);
                    }
                } else {
                    moveOne(
                            job,
                            object,
                            source,
                            destination,
                            sameConnection,
                            prefixCopy,
                            heartbeatGate,
                            pending,
                            checkpoints);
                }
            } catch (TransferCancelledException cancelled) {
                return finalise(job, TransferStatus.CANCELLED, firstError, pending);
            } catch (LostOwnershipException lost) {
                return stopped(job);
            } catch (RuntimeException failure) {
                job.setObjectsFailed(job.getObjectsFailed() + 1);
                // A SUCCEEDED row is replaced only when something was established about it
                // (SourceUnfitForDeleteException). `prior` was read before this loop, so it misses
                // a row moveOne wrote moments ago; PendingSourceDeleteException marks that case.
                if ((prior == null && !(failure instanceof PendingSourceDeleteException))
                        || failure instanceof SourceUnfitForDeleteException) {
                    pending.add(failedRecord(
                            job,
                            object.getKey(),
                            prefixCopy.destinationKeyFor(object.getKey()),
                            sizeOf(object),
                            failure.getMessage()));
                }
                if (firstError == null) {
                    firstError = failure.getMessage();
                }
                log.warn("Transfer {} could not move {}", job.getId(), object.getKey(), failure);
            }
            TransferJob flushed = flushIfDue(job, heartbeatGate, firstError, pending);
            if (flushed != null) {
                return flushed;
            }
        }
        if (job.getObjectsFailed() == 0) {
            return finalise(job, TransferStatus.SUCCEEDED, null, pending);
        }
        return finalise(
                job, job.getObjectsDone() == 0 ? TransferStatus.FAILED : TransferStatus.PARTIAL, firstError, pending);
    }

    /** {@code null} to keep going; otherwise the job to return at once. */
    private TransferJob cancelCheck(TransferJob job, String firstError, List<TransferJobObject> pending) {
        return switch (statusAction(job)) {
            case CANCEL -> finalise(job, TransferStatus.CANCELLED, firstError, pending);
            // No longer this worker's job, so nothing pending is written.
            case STOP -> stopped(job);
            case CONTINUE -> null;
        };
    }

    /** {@code null} to keep going; otherwise the job to return at once. */
    private TransferJob flushIfDue(
            TransferJob job, TimeGate heartbeatGate, String firstError, List<TransferJobObject> pending) {
        if ((heartbeatGate.due() || pending.size() >= MAX_PENDING_OBJECTS)
                && flushBatch(job, pending, () -> flushProgress(job)) == 0) {
            return statusAction(job) == StatusAction.CANCEL
                    ? finalise(job, TransferStatus.CANCELLED, firstError, pending)
                    : stopped(job);
        }
        return null;
    }

    /**
     * Credits a COPY object an earlier attempt finished, with no storage call. The size is this
     * attempt's listing's, the one {@code bytesTotal} was summed from. A MOVE goes through {@link
     * #resumeInterruptedDelete} instead.
     */
    private void skipAlreadyMoved(TransferJob job, S3ObjectBrief object, PriorSuccess prior) {
        creditFinishedMove(job, sizeOf(object), prior);
    }

    /**
     * Finishes a MOVE an earlier attempt recorded as {@code SUCCEEDED}. That row is written before
     * the delete runs, so it does not prove the source was deleted.
     *
     * A source that is gone was deleted. One still there is deleted only when it matches the
     * revision stored on the row; otherwise, or with no stored revision, the object fails. The row
     * is left as it is on success.
     */
    private void resumeInterruptedDelete(
            TransferJob job, String sourceKey, long size, PriorSuccess prior, StorageGateway source) {
        if (!source.doesObjectExist(job.getSourceBucket(), sourceKey)) {
            creditFinishedMove(job, size, prior);
            return;
        }
        // The check above blocks, so the claim may be gone.
        requireContinuing(job);
        // Before the HEAD, which could not change this answer.
        if (prior.sourceRevision() == null) {
            throw new SourceUnfitForDeleteException(
                    "an earlier attempt recorded no source revision for " + sourceKey + "; refusing to delete it");
        }
        ObjectMeta current = metadataOf(source, job.getSourceBucket(), sourceKey);
        requireContinuing(job);
        if (current == null) {
            // metadataOf answers null for a HEAD that failed. That is not a changed source, so the
            // row must stay.
            throw new IllegalStateException("could not read the source's metadata for " + sourceKey
                    + "; leaving the delete for a later attempt");
        }
        ObjectMeta baseline = decodeRevision(prior.sourceRevision());
        Map<String, Object> currentRaw = widenForComparison(stringifyRawMetadata(current.rawMetadata()));
        if (baseline != null && !baseline.rawMetadata().containsKey(ObjectMeta.VERSION_ID)) {
            // A revision stored before metadata carried the version id is compared without it.
            currentRaw.remove(ObjectMeta.VERSION_ID);
        }
        ObjectMeta normalizedCurrent = new ObjectMeta(currentRaw, current.userMetadata(), null);
        if (!sameRevision(baseline, normalizedCurrent)) {
            throw new SourceUnfitForDeleteException("the source object changed after an earlier attempt copied it ("
                    + whatChanged(baseline, normalizedCurrent) + "); refusing to delete " + sourceKey);
        }
        // A fresh heartbeat, because the delete has no checkpoint of its own. Outside the try, so a
        // cancel or a lost claim is not read as a failed delete.
        requireWriteSucceeded(job, flushProgress(job));
        try {
            source.deleteObject(job.getSourceBucket(), sourceKey);
        } catch (RuntimeException deleteFailed) {
            // A delete can land and still fail for the caller, by a timeout for example. Counting
            // that as a failure would make a finished move look unfinished.
            if (source.doesObjectExist(job.getSourceBucket(), sourceKey)) {
                throw deleteFailed;
            }
            log.warn(
                    "Transfer {} saw {} fail to delete but the source is gone; treating the move as finished",
                    job.getId(),
                    sourceKey,
                    deleteFailed);
        }
        creditFinishedMove(job, size, prior);
    }

    private void creditFinishedMove(TransferJob job, long size, PriorSuccess prior) {
        job.setObjectsDone(job.getObjectsDone() + 1);
        job.setBytesDone(job.getBytesDone() + size);
        if (Boolean.TRUE.equals(prior.serverSide())) {
            job.setServerSideBytes(job.getServerSideBytes() + size);
        }
    }

    private void moveOne(
            TransferJob job,
            S3ObjectBrief object,
            StorageGateway source,
            StorageGateway destination,
            boolean sameConnection,
            PrefixCopy prefixCopy,
            TimeGate heartbeatGate,
            List<TransferJobObject> pending,
            Map<String, StoredCheckpoint> checkpoints) {
        ObjectCopy copy = new ObjectCopy(
                job.getSourceBucket(),
                object.getKey(),
                sizeOf(object),
                job.getDestinationBucket(),
                prefixCopy.destinationKeyFor(object.getKey()));
        boolean move = job.getMode() == TransferMode.MOVE;
        ObjectMeta sourceBeforeCopy = move ? metadataOf(source, copy.sourceBucket(), copy.sourceKey()) : null;

        // Any checkpoint here is an upload an earlier failed attempt left open. Also passed on when
        // this attempt would not go multipart: a source that shrank still has parts to abort.
        ObjectMover.UploadCheckpoint existingUpload =
                mover.isMultipart(copy.size(), sameConnection) || checkpoints.containsKey(object.getKey())
                        ? checkpointFor(object.getKey(), checkpoints)
                        : null;
        RunnerCheckpoint checkpoint = new RunnerCheckpoint(
                job, object.getKey(), copy.destinationKey(), existingUpload, heartbeatGate, pending);
        // A fresh heartbeat, because the calls up to the first part's checkpoint have none of their
        // own and apiCallTimeout alone does not keep them inside heartbeatTimeout.
        requireWriteSucceeded(job, flushProgress(job));
        // For MOVE this reuses the HEAD above; for COPY it is null and mover.copy reads its own.
        boolean serverSide =
                mover.copy(source, destination, sameConnection, copy, existingUpload, checkpoint, sourceBeforeCopy);

        if (move) {
            // The copy can block past the heartbeat timeout, so the claim is checked again before
            // the delete.
            requireContinuing(job);
            ObjectMeta sourceBeforeDelete = metadataOf(source, copy.sourceBucket(), copy.sourceKey());
            // And again, because the HEAD blocks too.
            requireContinuing(job);
            if (!sameRevision(sourceBeforeCopy, sourceBeforeDelete)) {
                throw new IllegalStateException("the source object changed after it was copied ("
                        + whatChanged(sourceBeforeCopy, sourceBeforeDelete) + "); refusing to delete "
                        + copy.sourceKey());
            }
            // The row must be durable before the delete, which cannot be undone, so it is written
            // alone instead of batched. If the claim is lost this throws and nothing is deleted.
            requireWriteSucceeded(
                    job,
                    flushOne(
                            job, succeededRecord(job, copy, serverSide, sourceBeforeDelete), () -> flushProgress(job)));
            try {
                source.deleteObject(copy.sourceBucket(), copy.sourceKey());
            } catch (RuntimeException deleteFailed) {
                // The row above is right, so a failed delete must not turn it into FAILED. A
                // timeout can fire after the delete landed, hence the check. The check can fail for
                // the same reason the delete did, and that proves nothing either.
                boolean sourceConfirmedGone;
                try {
                    sourceConfirmedGone = !source.doesObjectExist(copy.sourceBucket(), copy.sourceKey());
                } catch (RuntimeException existenceCheckFailed) {
                    PendingSourceDeleteException unresolved = new PendingSourceDeleteException(deleteFailed);
                    unresolved.addSuppressed(existenceCheckFailed);
                    throw unresolved;
                }
                if (sourceConfirmedGone) {
                    log.warn(
                            "Transfer {} saw {} fail to delete but the source is gone; treating the move as finished",
                            job.getId(),
                            copy.sourceKey(),
                            deleteFailed);
                } else {
                    // The copy landed and the delete did not. A later attempt finishes it from the
                    // row.
                    throw new PendingSourceDeleteException(deleteFailed);
                }
            }
        }
        job.setObjectsDone(job.getObjectsDone() + 1);
        job.setBytesDone(job.getBytesDone() + copy.size());
        if (serverSide) {
            job.setServerSideBytes(job.getServerSideBytes() + copy.size());
        }
        if (!move) {
            pending.add(succeededRecord(job, copy, serverSide, null));
        }
    }

    /**
     * Writes one row in a list of its own: left in {@code pending} after a failure, a later flush
     * would record a delete that never happened. A failed write reaches the caller, since the
     * source must not be deleted without its row.
     */
    private int flushOne(TransferJob job, TransferJobObject record, IntSupplier fencedWrite) {
        return writeRecordsWithFence(job, new ArrayList<>(List.of(record)), fencedWrite);
    }

    private static long sizeOf(S3ObjectBrief object) {
        return object.getSize() == null ? 0 : object.getSize();
    }

    /**
     * {@code null} when the metadata could not be read, which {@link #sameRevision} never counts as
     * unchanged.
     */
    private static ObjectMeta metadataOf(StorageGateway gateway, String bucket, String key) {
        try {
            return gateway.getObjectMetadata(bucket, key);
        } catch (StorageException lookupFailed) {
            return null;
        }
    }

    /** Names what differs, for the error the user sees. */
    private static String whatChanged(ObjectMeta before, ObjectMeta after) {
        if (before == null || after == null) {
            return "its metadata could not be read";
        }
        Set<String> keys = new java.util.TreeSet<>(before.rawMetadata().keySet());
        keys.addAll(after.rawMetadata().keySet());
        List<String> differing = keys.stream()
                .filter(key -> !Objects.equals(
                        before.rawMetadata().get(key), after.rawMetadata().get(key)))
                .collect(Collectors.toList());
        if (!before.userMetadata().equals(after.userMetadata())) {
            differing.add("user metadata");
        }
        return differing.isEmpty() ? "no field differs, so a read reported nothing" : String.join(", ", differing);
    }

    /**
     * Compares every header and the user metadata, not only ETag and last-modified: a metadata-only
     * replacement keeps the ETag, and last-modified has one-second resolution. Do not narrow this
     * to a list of fields.
     *
     * Storage class is left out, since a lifecycle transition changes it with nobody editing the
     * object. An absent ETag or last-modified counts as unconfirmed.
     */
    private static boolean sameRevision(ObjectMeta before, ObjectMeta after) {
        if (before == null || after == null) {
            return false;
        }
        return before.eTag() != null
                && before.lastModified() != null
                && before.rawMetadata().equals(after.rawMetadata())
                && before.userMetadata().equals(after.userMetadata());
    }

    /**
     * {@code STOP} covers everything that is neither running nor cancelling under this worker's
     * claim: a terminal status, a row that cannot be read, another worker's claim.
     */
    private enum StatusAction {
        CONTINUE,
        CANCEL,
        STOP
    }

    /**
     * Matches {@code workerId} and {@code attempt}, never status alone: once the reaper hands the
     * job to a second worker the row reads {@code RUNNING} again, and a first worker going on would
     * delete sources that belong to the other's attempt.
     */
    private StatusAction statusAction(TransferJob job) {
        JobOwnership ownership = repository.findOwnershipById(job.getId()).orElse(null);
        if (ownership == null
                || !Objects.equals(job.getWorkerId(), ownership.workerId())
                || job.getAttempt() != ownership.attempt()) {
            return StatusAction.STOP;
        }
        if (ownership.status() == TransferStatus.CANCELLING) {
            return StatusAction.CANCEL;
        }
        if (ownership.status() == TransferStatus.RUNNING) {
            return StatusAction.CONTINUE;
        }
        return StatusAction.STOP;
    }

    /** Throws for {@link StatusAction#CANCEL} or {@link StatusAction#STOP}; does nothing to continue. */
    private void requireContinuing(TransferJob job) {
        switch (statusAction(job)) {
            case CANCEL -> throw new TransferCancelledException();
            case STOP -> throw new LostOwnershipException();
            case CONTINUE -> {}
        }
    }

    /**
     * After a fenced write that matched no row: tells a pending cancel from a job that is no longer
     * this worker's. {@link StatusAction#CONTINUE} stops too, because the write did fail.
     */
    private void requireWriteSucceeded(TransferJob job, int rowsUpdated) {
        if (rowsUpdated == 0) {
            if (statusAction(job) == StatusAction.CANCEL) {
                throw new TransferCancelledException();
            }
            throw new LostOwnershipException();
        }
    }

    /** Returns the job without finalising it: it is no longer this worker's to finish. */
    private TransferJob stopped(TransferJob job) {
        log.warn(
                "Transfer {} is no longer this worker's to run (worker {} attempt {}); stopping without finalising",
                job.getId(),
                job.getWorkerId(),
                job.getAttempt());
        return job;
    }

    /**
     * A targeted update, never {@link TransferJobRepository#save}: {@code job} is detached, and
     * saving it whole would write its stale status over a {@code CANCELLING} set since. The fence
     * is described at {@link TransferJobRepository#recordProgress}.
     *
     * @return rows updated: 0 means this worker no longer owns the job, and must make no further
     *     storage call
     */
    private int flushProgress(TransferJob job) {
        Instant now = Instant.now();
        job.setHeartbeatAt(now);
        return repository.recordProgress(
                job.getId(),
                job.getWorkerId(),
                job.getAttempt(),
                job.getObjectsDone(),
                job.getObjectsFailed(),
                job.getBytesDone(),
                job.getServerSideBytes(),
                now);
    }

    /**
     * The terminal write, only while this worker's claim is on the row and still {@code RUNNING}.
     * No row matched means the job was reassigned or a cancel landed late; {@link
     * #handleUnownedFinalise} tells them apart.
     */
    private TransferJob finalise(
            TransferJob job, TransferStatus status, String error, List<TransferJobObject> pending) {
        job.setStatus(status);
        if (error != null) {
            job.setErrorText(error);
        }
        Instant now = Instant.now();
        job.setFinishedAt(now);
        job.setHeartbeatAt(now);
        int updated = flushBatch(
                job,
                pending,
                () -> repository.finalizeIfOwned(
                        job.getId(),
                        job.getWorkerId(),
                        job.getAttempt(),
                        job.getStatus(),
                        job.getErrorText(),
                        job.getObjectsDone(),
                        job.getObjectsFailed(),
                        job.getBytesDone(),
                        job.getServerSideBytes(),
                        job.getFinishedAt(),
                        job.getHeartbeatAt()));
        if (updated == 0) {
            handleUnownedFinalise(job, status, pending);
        } else {
            abandonOpenUploads(job);
        }
        return job;
    }

    /**
     * A cancel that landed after this worker's last check wins over the outcome it was about to
     * write. Any other status means the job is no longer this worker's.
     */
    private void handleUnownedFinalise(
            TransferJob job, TransferStatus attemptedStatus, List<TransferJobObject> pending) {
        if (repository.findStatusById(job.getId()).orElse(null) == TransferStatus.CANCELLING) {
            job.setStatus(TransferStatus.CANCELLED);
            int updated = flushBatch(
                    job,
                    pending,
                    () -> repository.finalizeCancelledIfOwned(
                            job.getId(),
                            job.getWorkerId(),
                            job.getAttempt(),
                            job.getErrorText(),
                            job.getObjectsDone(),
                            job.getObjectsFailed(),
                            job.getBytesDone(),
                            job.getServerSideBytes(),
                            job.getFinishedAt(),
                            job.getHeartbeatAt()));
            if (updated == 0) {
                log.warn(
                        "Transfer {} was cancelled but worker {} (attempt {}) no longer owns it; not overwriting",
                        job.getId(),
                        job.getWorkerId(),
                        job.getAttempt());
            } else {
                abandonOpenUploads(job);
            }
            return;
        }
        // pending is dropped: this worker no longer owns the job, so it writes nothing more for it.
        log.warn(
                "Transfer {} finished as {} but worker {} (attempt {}) no longer owns it; not overwriting",
                job.getId(),
                attemptedStatus,
                job.getWorkerId(),
                job.getAttempt());
    }

    /** Best-effort: a sweep that cannot even record its own failure must not throw out of cleanup. */
    private void touchQuietly(TransferJob job) {
        try {
            uploads.touchAll(job.getId(), Instant.now());
        } catch (RuntimeException touchFailed) {
            log.warn("Transfer {} could not be moved to the back of the upload sweep", job.getId(), touchFailed);
        }
    }

    /**
     * Aborts the uploads this job still has checkpointed, once it is terminal. No later attempt
     * will resume them, and their parts are billed in the user's bucket until something removes
     * them.
     *
     * Call it only after the terminal write landed: a newer attempt may still be using these
     * checkpoints. Never throws, since the job's outcome is already recorded.
     */
    void abandonOpenUploads(TransferJob job) {
        try {
            // A page at a time and without the parts manifest, which can be hundreds of kilobytes
            // per object and would fill the heap before the first abort.
            List<OpenUpload> remaining = uploads.findOpenUploads(job.getId(), PageRequest.of(0, MAX_PENDING_OBJECTS));
            if (remaining.isEmpty()) {
                return;
            }
            StorageGateway destination = workerGateway(
                    connections.getConnection(job.getUserId(), job.getDestinationConnectionId()),
                    job.getDestinationBucket());
            List<String> gone = new ArrayList<>();
            for (OpenUpload upload : remaining) {
                if (abortEveryIdConfirmingGone(destination, job, upload)) {
                    gone.add(upload.sourceKey());
                }
            }
            // In batches, for PostgreSQL's limit of 65,535 parameters.
            for (int from = 0; from < gone.size(); from += MAX_PENDING_OBJECTS) {
                uploads.deleteByJobIdAndSourceKeyIn(
                        job.getId(), gone.subList(from, Math.min(from + MAX_PENDING_OBJECTS, gone.size())));
            }
            if (gone.size() < remaining.size()) {
                // Some upload is not confirmed gone, so its row stays. Move the job to the back of
                // the sweep, or one that can never be aborted would keep every later job from being
                // looked at.
                touchQuietly(job);
            }
        } catch (RuntimeException cleanupFailed) {
            log.warn(
                    "Transfer {} finished but its still-open uploads could not be cleaned up; they may still be billed",
                    job.getId(),
                    cleanupFailed);
            // Also when the gateway could not be built, for a deleted connection for example.
            touchQuietly(job);
        }
    }

    /**
     * Only {@code NoSuchUpload} proves an upload gone. An abort that merely returned does not,
     * since a part still on the wire can land afterwards and reopen it.
     *
     * @return whether every upload this row names is confirmed gone, so the row can be deleted
     */
    private boolean abortEveryIdConfirmingGone(StorageGateway destination, TransferJob job, OpenUpload upload) {
        boolean everyIdConfirmedGone = true;
        for (String uploadId : idsOf(upload)) {
            try {
                destination.abortMultipartUpload(job.getDestinationBucket(), upload.destinationKey(), uploadId);
                everyIdConfirmedGone = false;
            } catch (StorageException abortFailed) {
                if (!abortFailed.isNoSuchUpload()) {
                    everyIdConfirmedGone = false;
                    log.warn(
                            "Transfer {} could not abort upload {} for {}; keeping its row so it can still be found",
                            job.getId(),
                            uploadId,
                            upload.destinationKey(),
                            abortFailed);
                }
            } catch (RuntimeException abortFailed) {
                everyIdConfirmedGone = false;
                log.warn(
                        "Transfer {} could not abort upload {} for {}; keeping its row so it can still be found",
                        job.getId(),
                        uploadId,
                        upload.destinationKey(),
                        abortFailed);
            }
        }
        return everyIdConfirmedGone;
    }

    /** The live upload and every abandoned one. */
    private static List<String> idsOf(OpenUpload upload) {
        Set<String> ids = new LinkedHashSet<>();
        if (upload.uploadId() != null && !upload.uploadId().isBlank()) {
            ids.add(upload.uploadId());
        }
        ids.addAll(deserializeIds(upload.abandonedUploadIds()));
        return List.copyOf(ids);
    }

    /**
     * The source is not the object an earlier attempt copied, or nothing says what that object was.
     * The only failure that may replace a SUCCEEDED row: any other proves nothing about the object.
     */
    private static final class SourceUnfitForDeleteException extends RuntimeException {
        private SourceUnfitForDeleteException(String message) {
            super(message);
        }
    }

    /**
     * The copy landed and its row says so, but the source could not be deleted. The row must
     * survive for a later attempt to finish the delete.
     */
    private static final class PendingSourceDeleteException extends RuntimeException {
        private PendingSourceDeleteException(Throwable cause) {
            super(
                    "copied to the destination but could not be deleted from the source; a later attempt will "
                            + "finish the move: " + reasonFor(cause),
                    cause);
        }

        /** Some exceptions carry no message, and "null" tells the user less than the type does. */
        private static String reasonFor(Throwable cause) {
            return cause.getMessage() != null
                    ? cause.getMessage()
                    : cause.getClass().getSimpleName();
        }
    }

    /**
     * The job is no longer this worker's, and it must stop at once, in the middle of an upload if
     * need be.
     */
    private static final class LostOwnershipException extends RuntimeException {}

    /** A cancel was noticed, possibly in the middle of an upload or a listing. */
    private static final class TransferCancelledException extends RuntimeException {}

    /**
     * Fires at most once per {@code interval}. Time, because a count of objects or parts takes
     * seconds or hours depending on their size.
     */
    private static final class TimeGate {
        private final Duration interval;
        private Instant last;

        TimeGate(Duration interval) {
            this.interval = interval;
            // Due on the first call, so the first object is checked at once.
            this.last = Instant.now().minus(interval);
        }

        boolean due() {
            Instant now = Instant.now();
            if (Duration.between(last, now).compareTo(interval) >= 0) {
                last = now;
                return true;
            }
            return false;
        }
    }
}
