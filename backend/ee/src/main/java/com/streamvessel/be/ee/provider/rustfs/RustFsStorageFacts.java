package com.streamvessel.be.ee.provider.rustfs;

import com.streamvessel.be.ee.ConditionalOnEnterprise;
import com.streamvessel.be.ee.provider.ProviderStorageFacts;
import com.streamvessel.be.service.storage.ProviderError;
import com.streamvessel.be.service.storage.StorageException;
import java.time.Duration;
import org.springframework.stereotype.Component;

/**
 * How RustFS 1.0.6 behaves, as generic code needs to know it. RustFS is the only provider, so every
 * Enterprise install uses these facts, bridge mode or not: {@code TradedKeys} also serves federated connections.
 */
@Component
@ConditionalOnEnterprise
public class RustFsStorageFacts implements ProviderStorageFacts {

    /** At most one JWKS fetch a minute per issuer, per RustFS node. */
    private static final Duration JWKS_REFRESH_COOLDOWN = Duration.ofMinutes(1);

    /** RustFS's reason when the token names a policy that does not exist. */
    public static final String POLICY_NOT_RESOLVED = "did not resolve to current policies";

    @Override
    public Duration jwksRefreshCooldown() {
        return JWKS_REFRESH_COOLDOWN;
    }

    @Override
    public boolean namesAMissingPolicy(StorageException refused) {
        ProviderError provider = refused.providerError();
        return provider != null
                && provider.status() == 400
                && provider.message() != null
                && provider.message().contains(POLICY_NOT_RESOLVED);
    }
}
