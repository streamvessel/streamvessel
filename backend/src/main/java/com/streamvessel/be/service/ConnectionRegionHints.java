package com.streamvessel.be.service;

import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.storage.RegionHints;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.function.BiConsumer;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * {@link RegionHints} for a saved connection: seeded from its {@code region_hints} column and
 * writing what it learns back there, so the server and the worker share it and a restart keeps it.
 *
 * Each write is a transaction of its own, because the calls that learn a region usually run
 * inside read-only ones. A region learned inside a write transaction is saved once that commits
 * instead: the caller may hold the row (a connection save, whose CORS pass learns regions) or have
 * just inserted it, and a write of its own would wait on it, or miss it. Any other wait for the
 * row is bounded to a second, and a write that gives up is learned again on a later call.
 */
@Slf4j
@Component
public class ConnectionRegionHints {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final S3ConnectionRepository connections;
    private final TransactionTemplate ownTransaction;

    public ConnectionRegionHints(S3ConnectionRepository connections, PlatformTransactionManager transactions) {
        this.connections = connections;
        this.ownTransaction = new TransactionTemplate(transactions);
        this.ownTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    public RegionHints of(S3ConnectionEntity connection) {
        if (connection.getId() == null) {
            return RegionHints.inMemory();
        }
        Account account = new Account(connection.getId(), connection.getServiceEndpoint(), connection.getAccessKey());
        Parsed parsed = parse(connection.getRegionHints());
        return new RegionHints(parsed.service(), parsed.buckets(), saver(account));
    }

    /** The row, and the endpoint and access key the hints were read under: a learn is kept only while they hold. */
    private record Account(UUID id, String endpoint, String accessKey) {}

    /** A bucket ({@code null} for the bucket-less calls) and the region it answered to. */
    private record Learned(String bucket, String region) {}

    /**
     * Saves at once, unless this thread is inside a write transaction: then everything learned is
     * saved together after it commits. The decision is taken here, on the thread that builds the
     * gateway, because a learn can happen on another one (the CORS pass runs a parallel stream),
     * which carries no transaction state.
     */
    private BiConsumer<String, String> saver(Account account) {
        if (!TransactionSynchronizationManager.isSynchronizationActive()
                || TransactionSynchronizationManager.isCurrentTransactionReadOnly()) {
            return (bucket, region) -> save(account, List.of(new Learned(bucket, region)));
        }
        Queue<Learned> pending = new ConcurrentLinkedQueue<>();
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                if (!pending.isEmpty()) {
                    save(account, List.copyOf(pending));
                }
            }
        });
        return (bucket, region) -> pending.add(new Learned(bucket, region));
    }

    /** One transaction for all of them. A failed write is logged and dropped: the calls that learned them have succeeded. */
    private void save(Account account, List<Learned> learned) {
        try {
            ownTransaction.executeWithoutResult(status -> {
                connections.boundLockWait();
                for (Learned one : learned) {
                    if (one.bucket() == null) {
                        connections.learnServiceRegion(
                                account.id(), account.endpoint(), account.accessKey(), one.region());
                    } else {
                        connections.learnBucketRegion(
                                account.id(), account.endpoint(), account.accessKey(), one.bucket(), one.region());
                    }
                }
            });
        } catch (RuntimeException notSaved) {
            log.warn("Could not save the regions learned for connection {}: {}", account.id(), notSaved.toString());
        }
    }

    /** Called when the endpoint or the access key changes: the old regions describe another account. */
    public void forget(UUID connectionId) {
        connections.clearRegionHints(connectionId);
    }

    record Parsed(String service, Map<String, String> buckets) {}

    /** Whatever cannot be read is treated as not known: a hint only saves a round trip. */
    static Parsed parse(String json) {
        Map<String, String> buckets = new HashMap<>();
        if (json == null || json.isBlank()) {
            return new Parsed(null, buckets);
        }
        try {
            JsonNode root = JSON.readTree(json);
            JsonNode service = root.path("service");
            root.path("buckets").properties().forEach(e -> {
                if (e.getValue().isString()) {
                    buckets.put(e.getKey(), e.getValue().asString());
                }
            });
            return new Parsed(service.isString() ? service.asString() : null, buckets);
        } catch (JacksonException unreadable) {
            log.warn("Ignoring unreadable region hints: {}", unreadable.getOriginalMessage());
            return new Parsed(null, buckets);
        }
    }
}
