package com.streamvessel.be.ee.provider;

import com.streamvessel.be.service.storage.StorageException;
import java.time.Duration;

/**
 * What generic code must know about how the provider's storage behaves. Each provider implements it
 * in its own package (RustFS: {@code provider/rustfs/RustFsStorageFacts}, Enterprise code).
 */
public interface ProviderStorageFacts {

    /** The least time between two JWKS fetches for one issuer; see provider-token-signer.md. */
    Duration jwksRefreshCooldown();

    /** Whether an STS refusal says the token names a policy that does not exist. */
    boolean namesAMissingPolicy(StorageException refused);
}
