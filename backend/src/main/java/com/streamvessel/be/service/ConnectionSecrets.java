package com.streamvessel.be.service;

import com.streamvessel.be.provider.federation.FederatedKeysUnavailableException;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.security.SecretDecryptionException;
import javax.crypto.BadPaddingException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.core.NestedExceptionUtils;
import org.springframework.stereotype.Service;

/**
 * Reads a saved connection's secret key. Every call site that needs a plaintext secret goes through
 * here, which makes it two things at once: the one place that knows which connection a failed
 * decryption belongs to, since {@link EncryptorService} is handed a value and a salt and cannot
 * tell, and the single refusal of a connection whose connector has no secret to read.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class ConnectionSecrets {

    private final EncryptorService encryptorService;

    public String secretKeyOf(S3ConnectionEntity connection) {
        // The chokepoint: every usable credential is built from here, so refusing a connector that
        // has none covers listing buckets, CORS, every REST and MCP object operation and the
        // transfer worker in one place.
        ConnectorGuard.requireObjectStorage(connection);
        if (connection.isFederated()) {
            // It stores no secret: S3ClientProvider signs it with keys traded for its user
            // (FederatedKeys). A path that asks for its secret anyway stops here with a mapped error.
            throw new FederatedKeysUnavailableException(connection.getId());
        }
        try {
            return encryptorService.decrypt(connection.getSecretKey(), connection.getSalt());
        } catch (SecretDecryptionException e) {
            record(connection, e);
            throw SecretDecryptionException.forConnection(connection.getId());
        }
    }

    /**
     * A failed tag check is the expected, recurring failure and its frames are identical every
     * time, so it is recorded as text — logging those frames is what once made this failure 96% of the log
     * volume. Any other cause is rare enough that it cannot flood, and since the HTTP advice and
     * the MCP mapper are both deliberately silent, this line is the only record of it.
     */
    private static void record(S3ConnectionEntity connection, SecretDecryptionException e) {
        Throwable root = NestedExceptionUtils.getMostSpecificCause(e);
        if (root instanceof BadPaddingException) {
            // delux nests the tag check inside its own IllegalStateException, so the root is the
            // diagnosis on both storage formats; the immediate cause would only be on v2.
            log.warn(
                    "Stored secret key is unreadable (userId={}, connectionId={}): {}: {}",
                    connection.getUserId(),
                    connection.getId(),
                    root.getClass().getSimpleName(),
                    root.getMessage());
        } else {
            log.warn(
                    "Stored secret key is unreadable (userId={}, connectionId={})",
                    connection.getUserId(),
                    connection.getId(),
                    e);
        }
    }
}
