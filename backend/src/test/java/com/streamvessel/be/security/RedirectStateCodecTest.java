package com.streamvessel.be.security;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.util.Base64Url;
import org.junit.jupiter.api.Test;

class RedirectStateCodecTest {

    @Test
    void encode_thenDecode_roundTrips() {
        var original = new StateWithRedirectURI("csrf-token", "/dashboard?tab=files");

        assertThat(RedirectStateCodec.decode(RedirectStateCodec.encode(original)))
                .contains(original);
    }

    @Test
    void encodedState_isUrlSafe() {
        // The state rides in a query parameter on the authorization redirect.
        String encoded = RedirectStateCodec.encode(new StateWithRedirectURI("csrf", "/a b/c?d=e&f=g"));

        assertThat(encoded).matches("[A-Za-z0-9._~-]+");
    }

    @Test
    void decode_springDefaultState_isEmpty() {
        // Base64URL's alphabet has no '.', so a default state can never be mistaken for ours.
        assertThat(RedirectStateCodec.decode("Zm9vYmFyLXJhbmRvbS1jc3JmLXRva2Vu"))
                .isEmpty();
    }

    @Test
    void decode_null_isEmpty() {
        assertThat(RedirectStateCodec.decode(null)).isEmpty();
    }

    @Test
    void decode_markedButNotJson_isEmpty() {
        String corrupt = RedirectStateCodec.MARKER + Base64Url.encode("not json".getBytes());

        assertThat(RedirectStateCodec.decode(corrupt)).isEmpty();
    }

    @Test
    void decode_markedButNotBase64_isEmpty() {
        assertThat(RedirectStateCodec.decode(RedirectStateCodec.MARKER + "!!!not-base64!!!"))
                .isEmpty();
    }
}
