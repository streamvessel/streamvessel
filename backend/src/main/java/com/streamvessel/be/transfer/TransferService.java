package com.streamvessel.be.transfer;

import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.model.PrefixCopy;
import com.streamvessel.be.transfer.dto.CreateTransferRequest;
import com.streamvessel.be.util.KeyPrefixes;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Limit;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.ObjectMapper;

/**
 * Everything a request may do with a transfer. Scoped by userId throughout, so a missing or
 * cross-user id resolves to 404 rather than to another account's job.
 */
@Service
@RequiredArgsConstructor
public class TransferService {

    private static final ObjectMapper JSON = new ObjectMapper();

    static final int MAX_LISTED_JOBS = 200;

    private final S3ConnectionService connections;
    private final TransferJobRepository repository;
    private final TransferJobObjectRepository objects;

    /**
     * Both connections are resolved before anything is written, so one the caller does not own
     * answers 404. Prefixes are normalized first, so the checks and the stored row see folder form.
     */
    public TransferJob create(Long userId, CreateTransferRequest request) {
        S3ConnectionEntity sourceConnection = connections.getConnection(userId, request.sourceConnectionId());
        S3ConnectionEntity destinationConnection = connections.getConnection(userId, request.destinationConnectionId());
        // Refused here, so no job exists that could never succeed.
        ConnectorGuard.requireS3(sourceConnection);
        ConnectorGuard.requireS3(destinationConnection);

        String sourcePrefix = KeyPrefixes.toFolderPrefix(request.sourcePrefix());
        String destinationPrefix = KeyPrefixes.toFolderPrefix(request.destinationPrefix());
        requireDistinctTarget(request, sourceConnection, destinationConnection, sourcePrefix, destinationPrefix);
        validateKeys(request.sourceKeys(), sourcePrefix);

        TransferJob job = new TransferJob();
        job.setUserId(userId);
        job.setSourceConnectionId(request.sourceConnectionId());
        job.setSourceBucket(request.sourceBucket());
        job.setSourcePrefix(sourcePrefix);
        job.setSourceKeys(request.sourceKeys() == null ? null : JSON.writeValueAsString(request.sourceKeys()));
        job.setDestinationConnectionId(request.destinationConnectionId());
        job.setDestinationBucket(request.destinationBucket());
        job.setDestinationPrefix(destinationPrefix);
        job.setMode(request.mode());
        job.setCreatedAt(Instant.now());
        return repository.save(job);
    }

    /**
     * Refuses a transfer whose output overlaps its own source. It asks {@link #sameBackend}, not
     * whether the connection ids match: two saved connections can name one bucket, and a MOVE
     * between them would copy each object onto itself and then delete it.
     */
    private static void requireDistinctTarget(
            CreateTransferRequest request,
            S3ConnectionEntity sourceConnection,
            S3ConnectionEntity destinationConnection,
            String sourcePrefix,
            String destinationPrefix) {
        if (!sameBackend(
                sourceConnection, request.sourceBucket(), destinationConnection, request.destinationBucket())) {
            return;
        }
        PrefixCopy copy = new PrefixCopy(
                request.sourceBucket(),
                sourcePrefix,
                request.destinationBucket(),
                destinationPrefix,
                request.mode() == TransferMode.MOVE);
        if (copy.prefixesOverlap()) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "The source and destination prefixes overlap: " + sourcePrefix + " and " + destinationPrefix);
        }
    }

    /**
     * Same endpoint and bucket means the same storage. Access keys are not compared, since many
     * keys can reach one bucket. Endpoints compare without scheme, case or trailing slash. Two
     * different AWS hostnames for one bucket are not recognised as the same; the design note says
     * why.
     */
    private static boolean sameBackend(S3ConnectionEntity a, String bucketA, S3ConnectionEntity b, String bucketB) {
        return bucketA.equals(bucketB)
                && normalizedEndpoint(a.getServiceEndpoint()).equals(normalizedEndpoint(b.getServiceEndpoint()));
    }

    private static String normalizedEndpoint(String endpoint) {
        if (endpoint == null) {
            return "";
        }
        String normalized = endpoint.strip().toLowerCase(Locale.ROOT).replaceFirst("^[a-z][a-z0-9+.-]*://", "");
        while (normalized.endsWith("/")) {
            normalized = normalized.substring(0, normalized.length() - 1);
        }
        return normalized;
    }

    /**
     * A destination key is the source key with its prefix replaced, so a key outside the prefix has
     * none. An empty list is refused, since nobody asks to move nothing.
     */
    private static void validateKeys(List<String> keys, String sourcePrefix) {
        if (keys == null) {
            return;
        }
        if (keys.isEmpty()) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "sourceKeys is empty; omit it entirely to move everything under the prefix");
        }
        for (String key : keys) {
            if (key == null) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "sourceKeys must not contain a null entry");
            }
            if (!key.startsWith(sourcePrefix)) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "key is not under the source prefix: " + key);
            }
        }
    }

    /** Newest first; past {@link #MAX_LISTED_JOBS} the oldest finished jobs are left out, then the oldest queued. */
    public List<TransferJobSummary> list(Long userId) {
        return repository.findSummaries(userId, Limit.of(MAX_LISTED_JOBS)).stream()
                .map(TransferJobSummary.class::cast)
                .sorted(Comparator.comparing(TransferJobSummary::getCreatedAt).reversed())
                .toList();
    }

    public TransferJob get(Long userId, UUID id) {
        return repository
                .findByIdAndUserId(id, userId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
    }

    /** {@link #get} first, so another user's job answers 404. */
    public Page<TransferJobObject> listObjects(Long userId, UUID id, TransferObjectOutcome outcome, Pageable pageable) {
        get(userId, id);
        return outcome == null
                ? objects.findByJobId(id, pageable)
                : objects.findByJobIdAndOutcome(id, outcome, pageable);
    }

    /**
     * A running job is asked to stop, and its worker finishes it. A queued one is finished here,
     * since no worker will ever claim it.
     */
    public TransferJob cancel(Long userId, UUID id) {
        TransferJob job = get(userId, id);
        if (job.getStatus().isTerminal() || job.getStatus() == TransferStatus.CANCELLING) {
            return job;
        }
        if (job.getStatus() == TransferStatus.QUEUED) {
            return cancelQueued(userId, job);
        }
        return cancelRunning(userId, job);
    }

    /**
     * A conditional update, because a worker can claim the job after the read above. No row matched
     * means it did, so decide again.
     */
    private TransferJob cancelQueued(Long userId, TransferJob job) {
        Instant now = Instant.now();
        if (repository.cancelIfQueued(job.getId(), now) == 0) {
            return cancel(userId, job.getId());
        }
        job.setStatus(TransferStatus.CANCELLED);
        job.setFinishedAt(now);
        return job;
    }

    /**
     * A conditional update, because the worker keeps writing counters that a whole-row save would
     * overwrite. Re-reads either way: for the current counters on success, or to decide again when
     * the job finished first.
     */
    private TransferJob cancelRunning(Long userId, TransferJob job) {
        if (repository.cancelIfRunning(job.getId()) == 0) {
            return cancel(userId, job.getId());
        }
        return get(userId, job.getId());
    }
}
