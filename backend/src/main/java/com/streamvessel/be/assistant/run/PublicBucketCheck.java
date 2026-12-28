package com.streamvessel.be.assistant.run;

import com.streamvessel.be.controller.dto.BucketExposureDto;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.BucketExposureService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * Whether anyone on the internet may read a bucket, for a copy into it: the exposure probe's two
 * unsigned readings, cached ten minutes. Only an owner's bucket can be probed: a shared one, or no
 * clear answer, is unknown.
 */
@Slf4j
@Component
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
@RequiredArgsConstructor
public class PublicBucketCheck {

    static final Duration CACHED = Duration.ofMinutes(10);
    static final int MAX_CACHED = 1000;

    public enum Exposure {
        PUBLIC,
        PRIVATE,
        UNKNOWN
    }

    private record Cached(Exposure exposure, Instant readAt) {}

    private final ConnectionShareService connectionShareService;
    private final BucketExposureService bucketExposureService;
    private final Map<String, Cached> cache = new ConcurrentHashMap<>();

    Exposure exposure(User user, UUID connectionId, String bucket) {
        String key = user.getId() + "/" + connectionId + "/" + bucket;
        Cached cached = cache.get(key);
        if (cached != null && cached.readAt().plus(CACHED).isAfter(Instant.now())) {
            return cached.exposure();
        }
        Exposure exposure = probe(user, connectionId, bucket);
        if (cache.size() >= MAX_CACHED) {
            cache.clear();
        }
        cache.put(key, new Cached(exposure, Instant.now()));
        return exposure;
    }

    private Exposure probe(User user, UUID connectionId, String bucket) {
        ConnectionAccess access =
                connectionShareService.findAccess(user, connectionId).orElse(null);
        if (access == null || !access.owner()) {
            return Exposure.UNKNOWN;
        }
        try {
            BucketExposureDto read = bucketExposureService.checkExposure(access.connection(), bucket);
            if ("public".equals(read.listing()) || "public".equals(read.objects())) {
                return Exposure.PUBLIC;
            }
            return "private".equals(read.listing()) && "private".equals(read.objects())
                    ? Exposure.PRIVATE
                    : Exposure.UNKNOWN;
        } catch (RuntimeException unread) {
            log.info("Exposure probe for a copy failed (connectionId={}): {}", connectionId, unread.toString());
            return Exposure.UNKNOWN;
        }
    }
}
