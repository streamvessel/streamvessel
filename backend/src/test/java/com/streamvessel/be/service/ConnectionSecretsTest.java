package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.streamvessel.be.provider.federation.FederatedKeysUnavailableException;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.CredentialMode;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.security.SecretDecryptionException;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.encrypt.Encryptors;
import org.springframework.web.server.ResponseStatusException;

/**
 * The seam that turns "this ciphertext will not open" into something an operator can act on.
 *
 * <p>The log must say which <em>row</em> failed, not only which <em>class</em>, without a stack
 * trace a request. Quiet but still diagnostic is the contract; both halves are pinned here.
 */
class ConnectionSecretsTest {

    private static final String PASSWORD = "master-password";
    private static final String SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
    private static final UUID CONNECTION_ID = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final long USER_ID = 42L;

    private final EncryptorService encryptor = new EncryptorService(PASSWORD, 10_000);
    private final ConnectionSecrets secrets = new ConnectionSecrets(encryptor);
    /** Stands in for the master password having changed since the row was written. */
    private final EncryptorService staleEncryptor = new EncryptorService("a-different-master-password", 10_000);

    private Logger logger;
    private ListAppender<ILoggingEvent> events;

    @BeforeEach
    void setUp() {
        logger = (Logger) LoggerFactory.getLogger(ConnectionSecrets.class);
        events = new ListAppender<>();
        events.start();
        logger.addAppender(events);
    }

    @AfterEach
    void tearDown() {
        logger.detachAppender(events);
    }

    @Test
    void secretKeyOf_returnsTheStoredPlaintext() {
        assertThat(secrets.secretKeyOf(connectionHolding(SECRET))).isEqualTo(SECRET);
    }

    /** It stores no secret; until the token trade its keys cannot be got, and it says so. */
    @Test
    void secretKeyOf_aFederatedConnectionIsRefusedWithItsOwnError() {
        var connection = new S3ConnectionEntity();
        connection.setId(CONNECTION_ID);
        connection.setUserId(USER_ID);
        connection.setConnector(Connector.S3);
        connection.setCredentialMode(CredentialMode.FEDERATED);

        assertThatThrownBy(() -> secrets.secretKeyOf(connection))
                .isInstanceOf(FederatedKeysUnavailableException.class)
                .extracting(e -> ((FederatedKeysUnavailableException) e).getConnectionId())
                .isEqualTo(CONNECTION_ID);
    }

    @Test
    void secretKeyOf_whenTheSecretIsUnreadable_namesTheConnectionOnTheException() {
        assertThatThrownBy(() -> secrets.secretKeyOf(connectionWithAnUnreadableSecret()))
                .isInstanceOf(SecretDecryptionException.class)
                .extracting(e -> ((SecretDecryptionException) e).getConnectionId())
                .isEqualTo(CONNECTION_ID);
    }

    @Test
    void secretKeyOf_whenTheSecretIsUnreadable_logsBothIdsOnce() {
        assertThatThrownBy(() -> secrets.secretKeyOf(connectionWithAnUnreadableSecret()));

        assertThat(warnings())
                .singleElement()
                .satisfies(event -> assertThat(event.getFormattedMessage())
                        .contains("userId=" + USER_ID)
                        .contains(CONNECTION_ID.toString()));
    }

    @Test
    void secretKeyOf_whenTheSecretIsUnreadable_logsNoStackTrace() {
        assertThatThrownBy(() -> secrets.secretKeyOf(connectionWithAnUnreadableSecret()));

        assertThat(warnings())
                .singleElement()
                .satisfies(event -> assertThat(event.getThrowableProxy())
                        .as("a stack trace here is what flooded the log destination")
                        .isNull());
    }

    @Test
    void secretKeyOf_whenTheSecretIsUnreadable_neverLogsTheCiphertextOrSalt() {
        var connection = connectionWithAnUnreadableSecret();

        assertThatThrownBy(() -> secrets.secretKeyOf(connection));

        assertThat(warnings())
                .singleElement()
                .satisfies(event -> assertThat(event.getFormattedMessage())
                        .doesNotContain(connection.getSecretKey())
                        .doesNotContain(connection.getSalt()));
    }

    @Test
    void secretKeyOf_whenTheSecretIsUnreadable_recordsWhyNotJustThat() {
        // Suppressing the frames must not also suppress the diagnosis. Without the cause's type the
        // WARN is a constant, and an operator cannot tell a rotated master password (a tag
        // mismatch) from a damaged row — which is the first question such a failure raises.
        assertThatThrownBy(() -> secrets.secretKeyOf(connectionWithAnUnreadableSecret()));

        assertThat(warnings())
                .singleElement()
                .satisfies(event -> assertThat(event.getFormattedMessage()).contains("AEADBadTagException"));
    }

    @Test
    void secretKeyOf_whenALegacyRowIsUnreadable_recordsTheCryptographicCauseNotItsWrapper() {
        // delux nests the tag check one level deeper than a v2 row, inside its own
        // IllegalStateException("...bad padding"). Reporting that wrapper would hide the
        // diagnosis for every legacy row.
        assertThatThrownBy(() -> secrets.secretKeyOf(connectionWithAnUnreadableLegacySecret()));

        assertThat(warnings())
                .singleElement()
                .satisfies(event -> assertThat(event.getFormattedMessage()).contains("AEADBadTagException"));
    }

    @Test
    void secretKeyOf_whenTheFailureIsNotAFailedTagCheck_keepsTheStackTrace() {
        // The flood was one recurring cause. Anything else is rare enough that its frames cannot
        // flood, and with the advice and MCP both deliberately silent this WARN is the only record
        // that exists — dropping the trace here would hide the failure rather than fix it.
        var connection = connectionHolding(SECRET);
        connection.setSecretKey("v2:missing-a-segment");

        assertThatThrownBy(() -> secrets.secretKeyOf(connection));

        assertThat(warnings())
                .singleElement()
                .satisfies(event -> assertThat(event.getThrowableProxy()).isNotNull());
    }

    /**
     * The one place a stored connection becomes a usable credential, so the one guard that covers
     * listing buckets, CORS, every object operation and the transfer worker at once. A connector
     * that stores no secret would otherwise reach the decrypt and answer 409 — the status that
     * means a damaged row the user must re-enter.
     */
    @Test
    void secretKeyOf_refusesAConnectionThatIsNotS3_namingTheConnectorItFound() {
        var connection = connectionHolding(SECRET);
        connection.setConnector(Connector.GITHUB);
        connection.setSecretKey(null);

        assertThatThrownBy(() -> secrets.secretKeyOf(connection))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("github")
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);
    }

    private List<ILoggingEvent> warnings() {
        return events.list.stream().filter(e -> e.getLevel() == Level.WARN).toList();
    }

    /** Legacy delux hex under a master password that no longer matches. */
    private S3ConnectionEntity connectionWithAnUnreadableLegacySecret() {
        var connection = connectionHolding(SECRET);
        connection.setSecretKey(Encryptors.delux("a-different-master-password", connection.getSalt())
                .encrypt(SECRET));
        return connection;
    }

    private S3ConnectionEntity connectionHolding(String secretKey) {
        var connection = new S3ConnectionEntity();
        connection.setId(CONNECTION_ID);
        connection.setUserId(USER_ID);
        connection.setSalt(encryptor.createSalt());
        connection.setSecretKey(encryptor.encrypt(secretKey, connection.getSalt()));
        return connection;
    }

    /** A row whose master password no longer matches. */
    private S3ConnectionEntity connectionWithAnUnreadableSecret() {
        var connection = connectionHolding(SECRET);
        connection.setSecretKey(staleEncryptor.encrypt(SECRET, connection.getSalt()));
        return connection;
    }
}
