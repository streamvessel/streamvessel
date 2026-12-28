package com.streamvessel.be.ee.provider.pickup;

import com.streamvessel.be.ee.provider.signer.ConditionalOnBridgeMode;
import com.streamvessel.be.util.WindowCounter;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.springframework.stereotype.Component;

/**
 * A per-address ceiling on console sign-ins, started or picked up. Each pickup costs calls to the provider's storage,
 * so this bounds the load one address can put on the provider's storage; the state already stops guessing.
 * In memory, per instance.
 */
@Component
@ConditionalOnBridgeMode
public class PickupAttemptLimiter {

    /** A person signs in once per console session; this is far above that. */
    static final int MAX_PER_WINDOW = 20;

    /** Its keys come from callers, so the counter is bounded too. */
    private static final int MAX_TRACKED_ADDRESSES = 10_000;

    private final WindowCounter attempts = new WindowCounter(Duration.ofMinutes(1), MAX_TRACKED_ADDRESSES);
    private final Clock clock;

    public PickupAttemptLimiter(Clock clock) {
        this.clock = clock;
    }

    public boolean allow(String address) {
        Instant now = clock.instant();
        if (attempts.remaining(address, MAX_PER_WINDOW, now) == 0) {
            return false;
        }
        attempts.add(address, 1, now);
        return true;
    }
}
