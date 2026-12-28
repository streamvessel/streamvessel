package com.streamvessel.be.controller.advice;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.controller.dto.error.CodedErrorResponse;
import com.streamvessel.be.provider.federation.FederatedConnectionLockedException;
import com.streamvessel.be.provider.federation.FederatedKeysUnavailableException;
import java.time.Clock;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Each refusal carries its status and its code, at the top level and in fieldErrors[0]. */
class FederatedConnectionRefusalTest {

    private static final UUID CONNECTION_ID = UUID.randomUUID();

    private final RefusalAdvice advice = new RefusalAdvice(Clock.systemUTC());

    @Test
    void aLockedConnectionIsA403() {
        var response = advice.locked(new FederatedConnectionLockedException(CONNECTION_ID));

        assertThat(response.getStatusCode().value()).isEqualTo(403);
        assertCoded(response.getBody(), "FederatedConnectionLocked");
    }

    @Test
    void missingKeysAreA503() {
        var response = advice.keysUnavailable(new FederatedKeysUnavailableException(CONNECTION_ID));

        assertThat(response.getStatusCode().value()).isEqualTo(503);
        assertCoded(response.getBody(), "FederatedKeysUnavailable");
    }

    private static void assertCoded(Object body, String errorCode) {
        assertThat(body).isInstanceOfSatisfying(CodedErrorResponse.class, coded -> {
            assertThat(coded.getErrorCode()).isEqualTo(errorCode);
            assertThat(coded.getConnectionId()).isEqualTo(CONNECTION_ID);
            assertThat(coded.getFieldErrors())
                    .singleElement()
                    .satisfies(field -> assertThat(field.getErrorCode()).isEqualTo(errorCode));
        });
    }
}
