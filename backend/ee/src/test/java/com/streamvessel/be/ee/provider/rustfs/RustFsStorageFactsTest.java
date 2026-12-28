package com.streamvessel.be.ee.provider.rustfs;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.service.storage.StorageException;
import java.time.Duration;
import org.junit.jupiter.api.Test;

class RustFsStorageFactsTest {

    private static final RustFsStorageFacts FACTS = new RustFsStorageFacts();

    @Test
    void onlyAPolicyThatDidNotResolveIsAMissingPolicy() {
        assertThat(FACTS.namesAMissingPolicy(
                        refusal(400, "InvalidRequest", "policies [\"reader\"] did not resolve to current policies")))
                .isTrue();
        assertThat(FACTS.namesAMissingPolicy(refusal(400, "InvalidArgument", "no policies are available")))
                .isFalse();
        assertThat(FACTS.namesAMissingPolicy(refusal(403, "AccessDenied", "token audience mismatch")))
                .isFalse();
    }

    @Test
    void rustFsFetchesAnIssuersKeysAtMostOnceAMinute() {
        assertThat(FACTS.jwksRefreshCooldown()).isEqualTo(Duration.ofMinutes(1));
    }

    private static StorageException refusal(int status, String code, String message) {
        return StorageException.service(code, status, message, message, null, null);
    }
}
