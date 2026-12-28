package com.streamvessel.be.ingest;

import com.streamvessel.be.ingest.dto.LeaseResponse;
import com.streamvessel.be.ingest.dto.UploadRequest;
import com.streamvessel.be.ingest.dto.UploadResponse;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.PresignedPut;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.util.BucketPath;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;

/**
 * Presigned PUTs for an authenticated agent. The key is chosen here, and the gateway is narrowed to
 * the agent's folder by {@link S3ClientProvider}, so {@code ScopedStorageGateway} — not this class —
 * is what keeps a key inside it.
 */
@Service
@RequiredArgsConstructor
public class IngestUploadService {

    private static final Pattern SHA256_HEX = Pattern.compile("[0-9a-fA-F]{64}");
    private static final Duration INSTANCE_TOUCH_INTERVAL = Duration.ofMinutes(1);
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final HexFormat HEX = HexFormat.of();
    /** Bounds the map below: past it the map is simply dropped, which costs only extra touches. */
    private static final int MAX_TRACKED_INSTANCES = 50_000;

    private final S3ConnectionRepository connections;
    private final S3ClientProvider s3ClientProvider;
    private final LogAgentInstanceRepository instances;
    private final IngestRateLimiter limiter;
    private final IngestProperties properties;
    private final Clock clock;
    /** When each instance's last_seen_at was last written, so most requests skip the write. */
    private final Map<LogAgentInstance.Key, Instant> instanceTouches = new ConcurrentHashMap<>();

    public UploadResponse upload(LogAgent agent, UploadRequest request) {
        String instance = requireInstance(request.instance());
        if (request.startTs() == null || request.endTs() == null) {
            throw IngestException.badRequest("invalid_request", "startTs and endTs are required");
        }
        Instant now = clock.instant();
        if (!IngestKeys.isAcceptableWindow(request.startTs(), request.endTs(), now)) {
            throw IngestException.badRequest(
                    "invalid_request",
                    "startTs must not be after endTs, older than 30 days, or endTs more than 5 minutes ahead");
        }
        if (request.sha256() == null || !SHA256_HEX.matcher(request.sha256()).matches()) {
            throw IngestException.badRequest("invalid_request", "sha256 must be 64 hex characters");
        }
        // Checked first, so a throttled caller costs no query and no presign (which can mean an AWS
        // region lookup); charged last, so a failing presign costs no quota.
        IngestLimits limits = IngestLimits.effective(agent.getLimits(), properties);
        long wait = limiter.uploadWait(agent.getId(), instance, limits);
        if (wait > 0) {
            throw IngestException.tooManyRequests(wait);
        }
        S3ConnectionEntity connection = liveConnection(agent);
        boolean newInstance = requireInstanceRoom(agent, instance);

        String tag = request.sha256().substring(0, 8).toLowerCase(Locale.ROOT);
        String key = IngestKeys.key(agent, instance, request.startTs(), request.endTs(), tag);
        StorageGateway gateway = gatewayFor(agent, connection);
        // A role session can cut the link short; it is signed for, and reports, what it can get.
        int minutes = gateway.effectivePresignMinutes((int) IngestProperties.UPLOAD_URL_LIFETIME.toMinutes());
        PresignedPut put = gateway.presignPut(agent.getBucket(), key, minutes, honoursIfNoneMatch(connection));
        limiter.chargeUploads(agent.getId(), instance, 1);
        registerInstance(agent, instance, newInstance);
        return new UploadResponse(put.url(), put.headers(), key, now.plus(Duration.ofMinutes(minutes)));
    }

    /**
     * Tops the instance up to its slot cap. A slot's key cannot carry a checksum or the data's own
     * window, neither of which exists yet: its window is the slot's validity hour and its tag random.
     */
    public LeaseResponse lease(LogAgent agent, String requestedInstance) {
        String instance = requireInstance(requestedInstance);
        boolean newInstance = requireInstanceRoom(agent, instance);
        long callWait = limiter.acquireLeaseCall(agent.getId(), instance, properties.leaseCallsPerMinute());
        if (callWait > 0) {
            throw IngestException.tooManyRequests(callWait);
        }
        S3ConnectionEntity connection = liveConnection(agent);
        IngestLimits limits = IngestLimits.effective(agent.getLimits(), properties);
        int missing = limiter.slotsAvailable(agent.getId(), instance, limits.maxSlots());
        if (missing == 0) {
            registerInstance(agent, instance, newInstance);
            return new LeaseResponse(List.of(), limits.maxSlots());
        }
        // As many as this minute's upload budget allows rather than all or nothing, so an agent
        // whose own budget is below its slot cap still gets slots; the rest come on a later lease.
        int granted = Math.min(missing, limiter.uploadsAvailable(agent.getId(), instance, limits));
        if (granted == 0) {
            throw IngestException.tooManyRequests(limiter.uploadWait(agent.getId(), instance, limits));
        }

        Instant now = clock.instant();
        boolean ifNoneMatch = honoursIfNoneMatch(connection);
        StorageGateway gateway = gatewayFor(agent, connection);
        // A role session can cut the link short, and the slot must not outlive its link.
        int minutes = gateway.effectivePresignMinutes((int) IngestProperties.SLOT_LIFETIME.toMinutes());
        Instant expiresAt = now.plus(Duration.ofMinutes(minutes));
        List<UploadResponse> slots = new ArrayList<>(granted);
        for (int i = 0; i < granted; i++) {
            byte[] tag = new byte[4];
            RANDOM.nextBytes(tag);
            String key = IngestKeys.key(agent, instance, now, expiresAt, HEX.formatHex(tag));
            PresignedPut put = gateway.presignPut(agent.getBucket(), key, minutes, ifNoneMatch);
            slots.add(new UploadResponse(put.url(), put.headers(), key, expiresAt));
        }
        limiter.chargeUploads(agent.getId(), instance, granted);
        limiter.recordSlots(agent.getId(), instance, Collections.nCopies(granted, expiresAt));
        registerInstance(agent, instance, newInstance);
        return new LeaseResponse(slots, limits.maxSlots());
    }

    /** The connection as it stands now: gone is a revocation, narrowed past the folder is scope_changed. */
    private S3ConnectionEntity liveConnection(LogAgent agent) {
        S3ConnectionEntity connection = connections
                .findByIdAndUserId(agent.getConnectionId(), agent.getUserId())
                .orElseThrow(IngestException::agentRevoked);
        if (!LogAgentService.insideConnection(connection, agent.getBucket(), agent.folder())) {
            throw IngestException.scopeChanged();
        }
        return connection;
    }

    /** Create-only writes where the provider honours them, so a replayed batch cannot overwrite. */
    private boolean honoursIfNoneMatch(S3ConnectionEntity connection) {
        return s3ClientProvider.capabilitiesOf(connection).honoursIfNoneMatch();
    }

    /** The extra grant is the agent's folder, so the scoped gateway refuses any key outside it. */
    private StorageGateway gatewayFor(LogAgent agent, S3ConnectionEntity connection) {
        Grant folder = Grant.ofConnectionScope(new BucketPath(agent.getBucket(), agent.folder()));
        return s3ClientProvider.getStorageGateway(ConnectionAccess.asOwner(connection), folder, agent.getBucket());
    }

    private static String requireInstance(String instance) {
        if (!IngestKeys.isValidInstance(instance)) {
            throw IngestException.badRequest(
                    "invalid_instance", "instance must match [A-Za-z0-9._-]{1,63} and not be . or ..");
        }
        return instance;
    }

    /**
     * Refuses a new name once the agent has {@link IngestProperties#maxInstances()}, before any quota
     * or limiter key is spent on it — the cap is what bounds an agent's limiter keys. Answers whether
     * the name is new.
     */
    private boolean requireInstanceRoom(LogAgent agent, String name) {
        LogAgentInstance.Key key = new LogAgentInstance.Key(agent.getId(), name);
        if (instanceTouches.containsKey(key) || instances.existsById(key)) {
            return false;
        }
        if (instances.countByAgentId(agent.getId()) >= properties.maxInstances()) {
            throw IngestException.tooManyInstances(properties.maxInstances());
        }
        return true;
    }

    /** Records a name {@link #requireInstanceRoom} admitted; last_seen_at at most once a minute. */
    private void registerInstance(LogAgent agent, String name, boolean isNew) {
        Instant now = clock.instant();
        LogAgentInstance.Key key = new LogAgentInstance.Key(agent.getId(), name);
        if (isNew) {
            LogAgentInstance instance = new LogAgentInstance();
            instance.setAgentId(agent.getId());
            instance.setName(name);
            instance.setFirstSeenAt(now);
            instance.setLastSeenAt(now);
            try {
                instances.save(instance);
            } catch (DataIntegrityViolationException concurrentFirstSighting) {
                // Another request registered the same name first; it is there either way.
            }
        } else {
            Instant lastTouch = instanceTouches.get(key);
            if (lastTouch != null && lastTouch.isAfter(now.minus(INSTANCE_TOUCH_INTERVAL))) {
                return;
            }
            instances.touch(agent.getId(), name, now, now.minus(INSTANCE_TOUCH_INTERVAL));
        }
        if (instanceTouches.size() >= MAX_TRACKED_INSTANCES) {
            instanceTouches.clear();
        }
        instanceTouches.put(key, now);
    }
}
