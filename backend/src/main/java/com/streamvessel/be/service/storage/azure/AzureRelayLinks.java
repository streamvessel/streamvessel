package com.streamvessel.be.service.storage.azure;

import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.security.SecretDecryptionException;
import com.streamvessel.be.util.Sha256;
import java.time.Instant;
import java.util.HexFormat;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

/**
 * Links to this server, where no link to Azure could be narrow enough. A link is its sealed ticket: nobody can
 * write one, or read which connection it is for. See {@code docs/design-notes/azure-connections.md}.
 */
@Component
public class AzureRelayLinks {

    public static final String PATH = "/azure/blob/";

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String SALT = HexFormat.of().formatHex(Sha256.bytes("azure-relay-link"), 0, 16);
    /** What every envelope {@link EncryptorService} writes begins with, left out of the address. */
    private static final String ENVELOPE = "v2:";

    /** {@link AzureRelayTicket}, under short names: a blob's name alone can fill half an address. */
    private record Sealed(
            UUID id, String s, AzureRelayTicket.Action a, String c, String b, long e, String d, String t, String k) {}

    /** @param storage {@link #storageOf} the account the link was made for */
    record Opened(UUID connectionId, String storage, AzureRelayTicket ticket) {}

    private final EncryptorService encryptor;
    private final String base;

    public AzureRelayLinks(
            EncryptorService encryptor,
            @Value("${app.front-end.base-url}") String frontEndBaseUrl,
            @Value("${server.servlet.context-path:}") String contextPath) {
        this.encryptor = encryptor;
        this.base = frontEndBaseUrl.replaceAll("/+$", "") + contextPath + PATH;
    }

    public Function<AzureRelayTicket, String> linksFor(UUID connectionId, AzureAccount account) {
        String storage = storageOf(account);
        return ticket -> base + seal(connectionId, storage, ticket);
    }

    /**
     * Tells one account from another, without the secret, which may be renewed. A link lives for days, and
     * a connection edited to another account must not have its old links open that one's files.
     */
    static String storageOf(AzureAccount account) {
        return Sha256.hex(account.name() + "\n" + account.endpoint()).substring(0, 16);
    }

    private String seal(UUID connectionId, String storage, AzureRelayTicket ticket) {
        Sealed sealed = new Sealed(
                connectionId,
                storage,
                ticket.action(),
                ticket.container(),
                ticket.blob(),
                ticket.expiresAt().getEpochSecond(),
                ticket.contentDisposition(),
                ticket.contentType(),
                ticket.blockId());
        return encryptor
                .encrypt(JSON.writeValueAsString(sealed), SALT)
                .substring(ENVELOPE.length())
                .replace(':', '.');
    }

    /** Empty for a token this server did not seal. An expired one opens: the caller says it has expired. */
    Optional<Opened> open(String token) {
        try {
            Sealed sealed = JSON.readValue(encryptor.decrypt(ENVELOPE + token.replace('.', ':'), SALT), Sealed.class);
            return Optional.of(new Opened(
                    sealed.id(),
                    sealed.s(),
                    new AzureRelayTicket(
                            sealed.a(),
                            sealed.c(),
                            sealed.b(),
                            Instant.ofEpochSecond(sealed.e()),
                            sealed.d(),
                            sealed.t(),
                            sealed.k())));
        } catch (SecretDecryptionException | JacksonException notOurs) {
            return Optional.empty();
        }
    }
}
