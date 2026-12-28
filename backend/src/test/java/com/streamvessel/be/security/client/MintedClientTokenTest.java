package com.streamvessel.be.security.client;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import org.junit.jupiter.api.Test;

class MintedClientTokenTest {

    /** Records auto-generate toString() over every component; a stray log.debug(minted) must not leak the secret. */
    @Test
    void toStringDoesNotExposeThePlaintextToken() {
        ClientAccessToken token = new ClientAccessToken();
        token.setUserId(7L);
        token.setCreatedAt(Instant.now());
        MintedClientToken minted = new MintedClientToken(token, "svcs_super-secret-plaintext-value");

        assertThat(minted.toString()).doesNotContain(minted.plaintext());
    }
}
