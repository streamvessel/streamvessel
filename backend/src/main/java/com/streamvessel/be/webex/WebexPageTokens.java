package com.streamvessel.be.webex;

import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.security.SecretDecryptionException;
import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.Sha256;
import java.nio.charset.StandardCharsets;
import java.util.HexFormat;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

/**
 * Seals the page tokens the Webex routes hand out, which carry Webex's own next-page links. Sealed
 * and bound to the connection, so a client cannot write a link of its own for the backend to send
 * the connection's token to, nor replay one connection's token on another.
 */
@Component
public class WebexPageTokens {

    private static final String SALT = HexFormat.of().formatHex(Sha256.bytes("webex-page-token"), 0, 16);

    private final EncryptorService encryptor;

    public WebexPageTokens(EncryptorService encryptor) {
        this.encryptor = encryptor;
    }

    public String seal(UUID connectionId, String plain) {
        String envelope = encryptor.encrypt(connectionId + "\n" + plain, SALT);
        return Base64Url.encode(envelope.getBytes(StandardCharsets.UTF_8));
    }

    /** The plain token; 400 for one that is tampered with or was handed out for another connection. */
    public String open(UUID connectionId, String sealed) {
        try {
            String plain = encryptor.decrypt(new String(Base64Url.decode(sealed), StandardCharsets.UTF_8), SALT);
            String prefix = connectionId + "\n";
            if (!plain.startsWith(prefix)) {
                throw invalid();
            }
            return plain.substring(prefix.length());
        } catch (SecretDecryptionException | IllegalArgumentException e) {
            throw invalid();
        }
    }

    private static ResponseStatusException invalid() {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, "pageToken is not valid");
    }
}
