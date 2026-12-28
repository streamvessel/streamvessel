package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.service.storage.CorsRule;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Two gateway methods deliberately answer "not configured" / "not present" from inside their own
 * try block, ahead of {@code translated} — {@code getCorsRules}'s {@code
 * NoSuchCORSConfiguration -> null} and {@code doesObjectExist}'s 404 -> false (see both methods'
 * own comments in {@code V2StorageGateway}: "stays inside, ahead of translation: ... is an answer,
 * not a failure"). Neither answer path was guarded against a real backend before this — only
 * {@code CorsServiceTest} exercised {@code getCorsRules}, and it mocks the gateway; every existing
 * {@code doesObjectExist} assertion in the suite is {@code isTrue()}.
 */
class StorageGatewayMissingResourceIT extends AbstractMiniStackGatewayIT {

    private static final String BUCKET = "missing-resource-it";

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
    }

    @Test
    void getCorsRulesReturnsNullWhenNoCorsIsConfigured() {
        StorageGateway gw = gateway();

        List<CorsRule> rules = gw.getCorsRules(BUCKET);

        assertThat(rules).isNull();
    }

    @Test
    void doesObjectExistReturnsFalseForAMissingKey() {
        StorageGateway gw = gateway();

        assertThat(gw.doesObjectExist(BUCKET, "does/not/exist.txt")).isFalse();
    }
}
