package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.versioning.VersioningRequestService;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.versioning.BucketVersioningService;
import com.streamvessel.be.util.BucketPath;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * Builds the card that asks about a change: what, where, how many objects, and the bucket's
 * versioning, read again for each card and cached one minute. What storage holds comes from
 * {@link ChangeInspector}, read once per call.
 */
@Slf4j
@Component
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
@RequiredArgsConstructor
public class ConfirmationCards {

    static final int KEYS_SHOWN = 20;
    static final Duration VERSIONING_CACHED = Duration.ofMinutes(1);
    static final int MAX_CACHED_VERSIONING = 1000;

    private record CachedVersioning(ConfirmCardVersioning versioning, Instant readAt) {}

    private final ConnectionShareService connectionShareService;
    private final BucketVersioningService bucketVersioningService;
    private final VersioningRequestService versioningRequests;
    private final Map<String, CachedVersioning> versioning = new ConcurrentHashMap<>();

    /**
     * The card for {@code classified}, from the facts read about it once; the caller resolves access
     * first, so an unreachable connection never gets one.
     */
    ConfirmChangeArgs card(User user, ClassifiedCall classified, ChangeInspector.ChangeFacts facts) {
        ChangeArguments args = classified.arguments();
        ConnectionAccess access = connectionShareService.resolveAccess(user, classified.connectionId());
        String name = access.connection().getConnectionName();
        // The bucket that loses or changes data: a move's source, a copy's destination, else the one written.
        String affected = classified.action() != ChangeAction.MOVE && args.copiesOrMoves()
                ? args.destinationBucket()
                : args.sourceBucket();
        ConfirmCardVersioning state = versioningOf(user, access, affected);
        ChangeInspector.Count count = facts.count();
        List<String> keys = args.keys();
        return ConfirmChangeArgs.builder()
                .confirmationId(UUID.randomUUID().toString())
                .toolCallId(classified.call().id())
                .action(classified.action())
                .connection(new ConfirmChangeArgs.ChangePlace(classified.connectionId(), name, args.sourceBucket()))
                .destination(
                        args.copiesOrMoves()
                                ? new ConfirmChangeArgs.ChangePlace(
                                        classified.connectionId(), name, args.destinationBucket())
                                : null)
                .keys(keys.size() > KEYS_SHOWN ? keys.subList(0, KEYS_SHOWN) : keys)
                .prefix(args.prefix())
                .destinationPrefix(args.destinationPrefix())
                .destinationKey(args.destinationKey())
                .storageClass(args.storageClass())
                .objects(count.counted() ? count.objects() : null)
                .bytes(count.bytes())
                .objectsAtDestination(facts.objectsAtDestination())
                .versioning(state)
                .overwrites(classified.action() == ChangeAction.OVERWRITE
                        || (classified.action() == ChangeAction.MOVE && args.overwrite()))
                .canStoreConsent(classified.callClass() == CallClass.CHANGE && !classified.reachesBeyondView())
                .canTurnOnVersioning(canTurnOnVersioning(access, affected, state))
                .canAskOwner(state.canBeTurnedOn() && versioningRequests.offered(access, affected))
                .owner(access.owner() ? null : versioningRequests.ownerName(access))
                .build();
    }

    /** The owner, on a connection that reaches the whole bucket, while the storage says versioning is off. */
    private static boolean canTurnOnVersioning(ConnectionAccess access, String bucket, ConfirmCardVersioning state) {
        // A provider's own connection leaves versioning to the provider, as it leaves CORS.
        if (!access.owner() || !state.canBeTurnedOn() || access.connection().isFederated()) {
            return false;
        }
        return BucketPath.parse(access.connection().getBucketPath()).reachesWholeBucket(bucket);
    }

    /**
     * Keyed by user as well: a recipient whose share does not cover a bucket must not see its state
     * from the owner's card. Bounded, since the bucket name comes from the model.
     */
    private ConfirmCardVersioning versioningOf(User user, ConnectionAccess access, String bucket) {
        if (ConnectorGuard.isAzure(access.connection())) {
            return ConfirmCardVersioning.NOT_SUPPORTED;
        }
        String key = user.getId() + "/" + access.connection().getId() + "/" + bucket;
        if (versioning.size() >= MAX_CACHED_VERSIONING) {
            Instant stale = Instant.now().minus(VERSIONING_CACHED);
            versioning.values().removeIf(entry -> entry.readAt().isBefore(stale));
            if (versioning.size() >= MAX_CACHED_VERSIONING) {
                versioning.clear();
            }
        }
        CachedVersioning cached = versioning.get(key);
        if (cached != null && cached.readAt().plus(VERSIONING_CACHED).isAfter(Instant.now())) {
            return cached.versioning();
        }
        ConfirmCardVersioning state;
        try {
            state = ConfirmCardVersioning.of(
                    bucketVersioningService.read(access, bucket).status());
        } catch (RuntimeException unreadable) {
            // A refused read must not stop the question, nor read as off: off offers a turn-on the storage may refuse.
            state = ConfirmCardVersioning.UNKNOWN;
            if (unreadable instanceof StorageException refused) {
                log.info(
                        "Versioning read failed for a card (connectionId={}): {}",
                        access.connection().getId(),
                        refused.summary());
            } else {
                log.warn(
                        "Versioning read failed for a card (connectionId={})",
                        access.connection().getId(),
                        unreadable);
            }
        }
        versioning.put(key, new CachedVersioning(state, Instant.now()));
        return state;
    }
}
