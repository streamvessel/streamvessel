package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.InstanceOfAssertFactories.throwable;

import com.streamvessel.be.service.storage.StorageException;
import org.junit.jupiter.api.Test;

/**
 * {@link com.streamvessel.be.service.storage.StorageGateway}'s class javadoc promises that no SDK
 * type crosses the boundary. A mock cannot test that promise — only a real backend produces a real
 * {@code NoSuchBucketException} — so the failure has to come from MiniStack itself.
 *
 * <p>The canonical example: {@code NoSuchBucket} from a listing is what the MCP
 * error mapping has to see to name the code back to the model.
 */
class StorageGatewayErrorTranslationIT extends AbstractMiniStackGatewayIT {

    private static final String MISSING_BUCKET = "no-such-bucket-error-translation-it";

    @Test
    void listingAMissingBucketRaisesATranslatedServiceErrorCarryingTheProviderCode() {
        assertThatThrownBy(() -> gateway().listPage(MISSING_BUCKET, "", "/", 10, null))
                .asInstanceOf(throwable(StorageException.class))
                .satisfies(e -> {
                    assertThat(e.getKind()).isEqualTo(StorageException.Kind.SERVICE);
                    assertThat(e.getErrorCode()).isEqualTo("NoSuchBucket");
                    assertThat(e.getStatusCode()).isEqualTo(404);
                });
    }

    /** Same bucket, a different unwrapped method — the widening is per-method, so spot-check a second. */
    @Test
    void headingAnObjectInAMissingBucketAlsoTranslates() {
        assertThatThrownBy(() -> gateway().getObjectMetadata(MISSING_BUCKET, "docs/a.txt"))
                .isInstanceOf(StorageException.class);
    }
}
