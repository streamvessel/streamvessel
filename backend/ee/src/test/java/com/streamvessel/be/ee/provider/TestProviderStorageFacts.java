package com.streamvessel.be.ee.provider;

import com.streamvessel.be.service.storage.StorageException;
import java.time.Duration;

/** Storage facts for generic tests: a one-minute JWKS cooldown, and no refusal names a missing policy. */
public final class TestProviderStorageFacts implements ProviderStorageFacts {

    @Override
    public Duration jwksRefreshCooldown() {
        return Duration.ofMinutes(1);
    }

    @Override
    public boolean namesAMissingPolicy(StorageException refused) {
        return false;
    }
}
