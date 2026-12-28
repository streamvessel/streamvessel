package com.streamvessel.be.zoom;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.recording.oauth.OAuthState;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.util.Base64Url;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/** The sealed state is what makes a completion bind to the user who started the sign-in. */
class ZoomStateSealerTest {

    private static final Instant NOW = Instant.parse("2026-10-31T10:00:00Z");
    private static final UUID CONNECTION = UUID.fromString("11111111-2222-3333-4444-555555555555");

    private final EncryptorService encryptor = new EncryptorService("test-password", 100);
    private final ZoomStateSealer sealer = new ZoomStateSealer(encryptor, Clock.fixed(NOW, ZoneOffset.UTC));

    private OAuthState<ZoomKind> state(Instant expiresAt) {
        return new OAuthState<>(
                7L, ZoomKind.COMPANY, "verifier-123", "https://app.streamvessel.test/cb?x=1", CONNECTION, expiresAt);
    }

    private static HttpStatus statusOf(Throwable e) {
        return HttpStatus.valueOf(((ResponseStatusException) e).getStatusCode().value());
    }

    @Test
    void whatIsSealedOpensUnchangedForTheSameUser() {
        String sealed = sealer.seal(state(NOW.plusSeconds(600)));

        OAuthState<ZoomKind> opened = sealer.open(sealed, 7L);

        assertThat(opened.kind()).isEqualTo(ZoomKind.COMPANY);
        assertThat(opened.codeVerifier()).isEqualTo("verifier-123");
        assertThat(opened.redirectUri()).isEqualTo("https://app.streamvessel.test/cb?x=1");
        assertThat(opened.connectionId()).isEqualTo(CONNECTION);
        assertThat(sealed).doesNotContain("verifier").matches("[A-Za-z0-9_-]+");
    }

    @Test
    void aStateWithoutAConnectionOpensWithNone() {
        String sealed =
                sealer.seal(new OAuthState<>(7L, ZoomKind.PERSONAL, "v", "https://a.test/", null, NOW.plusSeconds(60)));
        assertThat(sealer.open(sealed, 7L).connectionId()).isNull();
    }

    @Test
    void anotherUsersStateIsForbidden() {
        String sealed = sealer.seal(state(NOW.plusSeconds(600)));

        assertThatThrownBy(() -> sealer.open(sealed, 8L))
                .isInstanceOf(ResponseStatusException.class)
                .satisfies(e -> assertThat(statusOf(e)).isEqualTo(HttpStatus.FORBIDDEN));
    }

    @Test
    void anExpiredStateIsABadRequest() {
        String sealed = sealer.seal(state(NOW));

        assertThatThrownBy(() -> sealer.open(sealed, 7L))
                .isInstanceOf(ResponseStatusException.class)
                .satisfies(e -> assertThat(statusOf(e)).isEqualTo(HttpStatus.BAD_REQUEST));
    }

    @Test
    void aTamperedStateIsABadRequest() {
        String sealed = sealer.seal(state(NOW.plusSeconds(600)));
        String envelope = new String(Base64Url.decode(sealed), StandardCharsets.UTF_8);
        char last = envelope.charAt(envelope.length() - 1);
        String flipped = envelope.substring(0, envelope.length() - 1) + (last == 'A' ? 'B' : 'A');
        String tampered = Base64Url.encode(flipped.getBytes(StandardCharsets.UTF_8));

        assertThatThrownBy(() -> sealer.open(tampered, 7L))
                .isInstanceOf(ResponseStatusException.class)
                .satisfies(e -> assertThat(statusOf(e)).isEqualTo(HttpStatus.BAD_REQUEST));
        assertThatThrownBy(() -> sealer.open("not a state", 7L))
                .isInstanceOf(ResponseStatusException.class)
                .satisfies(e -> assertThat(statusOf(e)).isEqualTo(HttpStatus.BAD_REQUEST));
    }
}
