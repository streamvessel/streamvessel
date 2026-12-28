package com.streamvessel.be.recording.oauth;

import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.security.SecretDecryptionException;
import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.Sha256;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.HexFormat;
import java.util.UUID;
import java.util.function.Function;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/**
 * Seals an {@link OAuthState} with {@link EncryptorService}'s AES-GCM, so the client cannot read the
 * PKCE verifier and any change to the state fails the tag check. One fixed salt per provider, so the
 * slow key derivation runs once per process, not once per sign-in; GCM's random IV keeps every seal
 * distinct. Each provider keeps its own version word and salt label, so a state sealed for one never
 * opens for another, and states already handed out still open after a deploy.
 */
public class OAuthStateSealer<K extends GrantKind> {

    private final String providerName;
    private final String version;
    private final String salt;
    private final Function<String, K> kindParser;
    private final EncryptorService encryptor;
    private final Clock clock;

    /**
     * @param saltLabel hashed into the salt; changing it makes every state in flight unreadable
     * @param kindParser the kind for its wire name, throwing IllegalArgumentException for an unknown one
     */
    public OAuthStateSealer(
            String providerName,
            String version,
            String saltLabel,
            Function<String, K> kindParser,
            EncryptorService encryptor,
            Clock clock) {
        this.providerName = providerName;
        this.version = version;
        this.salt = HexFormat.of().formatHex(Sha256.bytes(saltLabel), 0, 16);
        this.kindParser = kindParser;
        this.encryptor = encryptor;
        this.clock = clock;
    }

    public String seal(OAuthState<K> state) {
        String plain = String.join(
                "\n",
                version,
                String.valueOf(state.userId()),
                state.kind().wireName(),
                state.codeVerifier(),
                Base64Url.encode(state.redirectUri().getBytes(StandardCharsets.UTF_8)),
                state.connectionId() == null ? "-" : state.connectionId().toString(),
                String.valueOf(state.expiresAt().getEpochSecond()));
        return Base64Url.encode(encryptor.encrypt(plain, salt).getBytes(StandardCharsets.UTF_8));
    }

    /**
     * The state, if it is intact, unexpired and was minted for {@code userId}: 400 for a state that is
     * tampered or expired, 403 for one minted for someone else.
     */
    public OAuthState<K> open(String sealed, Long userId) {
        OAuthState<K> state = read(sealed);
        if (!clock.instant().isBefore(state.expiresAt())) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "The " + providerName + " sign-in expired; start it again");
        }
        if (!state.userId().equals(userId)) {
            throw new ResponseStatusException(
                    HttpStatus.FORBIDDEN, "This " + providerName + " sign-in was started by someone else");
        }
        return state;
    }

    private OAuthState<K> read(String sealed) {
        try {
            String envelope = new String(Base64Url.decode(sealed), StandardCharsets.UTF_8);
            String[] parts = encryptor.decrypt(envelope, salt).split("\n", -1);
            if (parts.length != 7 || !version.equals(parts[0])) {
                throw tampered();
            }
            return new OAuthState<>(
                    Long.valueOf(parts[1]),
                    kindParser.apply(parts[2]),
                    parts[3],
                    new String(Base64Url.decode(parts[4]), StandardCharsets.UTF_8),
                    "-".equals(parts[5]) ? null : UUID.fromString(parts[5]),
                    Instant.ofEpochSecond(Long.parseLong(parts[6])));
        } catch (SecretDecryptionException | IllegalArgumentException e) {
            throw tampered();
        }
    }

    private ResponseStatusException tampered() {
        return new ResponseStatusException(
                HttpStatus.BAD_REQUEST, "The " + providerName + " sign-in state is not valid");
    }
}
