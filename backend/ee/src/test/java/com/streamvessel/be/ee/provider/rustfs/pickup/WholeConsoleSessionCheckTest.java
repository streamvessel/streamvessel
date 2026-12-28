package com.streamvessel.be.ee.provider.rustfs.pickup;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.ee.provider.pickup.ConsoleSession;
import com.streamvessel.be.ee.provider.pickup.PickupRefusedException;
import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** Which RustFS session tokens are a whole console session of the user RustFS named. */
class WholeConsoleSessionCheckTest {

    private final WholeConsoleSessionCheck policy = new WholeConsoleSessionCheck();

    private static ConsoleSession withToken(String token) {
        return new ConsoleSession("access", "secret", token, Instant.now().plusSeconds(3600));
    }

    @Test
    void aConsoleSessionOfTheUserPasses() {
        assertThat(policy.requireWholeSessionOf(
                        "carol",
                        withToken(TestRustFsSessionTokens.withClaims("{\"parent\":\"carol\",\"exp\":1700000000}"))))
                .isEqualTo(Instant.ofEpochSecond(1700000000));
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "{\"parent\":\"carol\",\"exp\":1,\"sessionPolicy\":\"e30\"}",
                "{\"parent\":\"dave\",\"exp\":1}",
                "{\"exp\":1}",
                "{\"parent\":\"carol\"}",
                "{\"parent\":\"carol\",\"exp\":\"soon\"}",
                "[\"parent\"]",
            })
    void anythingElseIsRefused(String claims) {
        assertRefused(TestRustFsSessionTokens.withClaims(claims));
    }

    @ParameterizedTest
    @ValueSource(strings = {"not-a-jwt", "a.b", "a.!!!.c", "a.b.c.d"})
    void aTokenThatIsNotRustFsShapeIsRefused(String token) {
        assertRefused(token);
    }

    private void assertRefused(String token) {
        assertThatThrownBy(() -> policy.requireWholeSessionOf("carol", withToken(token)))
                .isInstanceOfSatisfying(
                        PickupRefusedException.class,
                        refused -> org.assertj.core.api.Assertions.assertThat(refused.getRefusal())
                                .isEqualTo(PickupRefusedException.Refusal.NOT_A_CONSOLE_SESSION));
    }
}
