package com.streamvessel.be.webhook.delivery;

import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;

/** Sends in flight to each target host, at most {@code perHost} at once, so one slow target can't take every slot. */
public final class PerHostSlots {

    private final int perHost;
    /** A host with nothing in flight has no entry. */
    private final Map<String, Integer> inFlight = new ConcurrentHashMap<>();

    public PerHostSlots(int perHost) {
        this.perHost = perHost;
    }

    public boolean tryAcquire(String host) {
        boolean[] acquired = {false};
        inFlight.compute(host, (key, count) -> {
            int now = count == null ? 0 : count;
            acquired[0] = now < perHost;
            return acquired[0] ? now + 1 : count;
        });
        return acquired[0];
    }

    public void release(String host) {
        inFlight.computeIfPresent(host, (key, count) -> count <= 1 ? null : count - 1);
    }

    public Set<String> full() {
        return inFlight.entrySet().stream()
                .filter(entry -> entry.getValue() >= perHost)
                .map(Map.Entry::getKey)
                .collect(Collectors.toSet());
    }
}
