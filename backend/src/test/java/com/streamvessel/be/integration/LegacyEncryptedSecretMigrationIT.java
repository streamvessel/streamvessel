package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.account.S3ConnectionService;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.security.crypto.encrypt.Encryptors;
import org.springframework.security.crypto.keygen.KeyGenerators;
import org.springframework.test.context.ActiveProfiles;

/**
 * Proves the migration promise against a real PostgreSQL: an S3 secret already in
 * prod — written by the legacy {@code Encryptors.delux} scheme — stays readable, and re-encrypts
 * to v2 on the next write, all without the user re-entering the key.
 *
 * <p>Rows are inserted the way prod's data actually looks (legacy ciphertext straight into the
 * column), not via the service, so this genuinely exercises the backward-compatible read path.
 * The {@code flyway-it} profile hard-codes {@code app.password=test-password}, which must match
 * the password these fixtures encrypt with.
 */
@SpringBootTest
@ActiveProfiles("flyway-it")
class LegacyEncryptedSecretMigrationIT extends AbstractPostgresIT {

    private static final String APP_PASSWORD = "test-password";
    private static final long USER_ID = 4242L;
    private static final String SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";

    @Autowired
    S3ConnectionService s3ConnectionService;

    @Autowired
    ConnectionSecrets connectionSecrets;

    @Autowired
    S3ConnectionRepository repository;

    @BeforeEach
    void clean() {
        repository.deleteAll();
    }

    @Test
    void legacyDeluxRow_isStillDecryptable() {
        UUID id = persistLegacyConnection();

        assertThat(readSecretKey(id))
                .as("a delux-encrypted secret from before this change must still decrypt")
                .isEqualTo(SECRET);
    }

    @Test
    void legacyRow_isLazilyReEncryptedToV2_onNextWrite() {
        UUID id = persistLegacyConnection();
        assertThat(repository.findByIdAndUserId(id, USER_ID).orElseThrow().getSecretKey())
                .as("precondition: stored as legacy hex, not a v2 envelope")
                .doesNotStartWith("v2:");

        // A rotation of the secret is the "next write" that migrates the row.
        var dto = new S3ConnectionDto();
        dto.setSecretKey("AKIAnewrotatedsecretkey0000000000000000");
        dto.setAccessKey("access");
        dto.setServiceEndpoint("https://s3.example.com");
        s3ConnectionService.updateConnection(USER_ID, id, dto, "https://app.example.com");

        S3ConnectionEntity migrated = repository.findByIdAndUserId(id, USER_ID).orElseThrow();
        assertThat(migrated.getSecretKey())
                .as("the rewritten secret is now a v2 envelope")
                .startsWith("v2:");
        assertThat(readSecretKey(id)).isEqualTo("AKIAnewrotatedsecretkey0000000000000000");
    }

    /** Loads the row and decrypts it the way the storage client factory does. */
    private String readSecretKey(UUID id) {
        return connectionSecrets.secretKeyOf(s3ConnectionService.getConnection(USER_ID, id));
    }

    /** Inserts a row exactly as the older code would have: a legacy delux ciphertext. */
    private UUID persistLegacyConnection() {
        String salt = KeyGenerators.string().generateKey();
        var entity = new S3ConnectionEntity();
        entity.setUserId(USER_ID);
        entity.setAccessKey("AKIAEXAMPLEACCESSKEY");
        entity.setSalt(salt);
        entity.setSecretKey(Encryptors.delux(APP_PASSWORD, salt).encrypt(SECRET));
        entity.setServiceEndpoint("https://s3.example.com");
        return repository.save(entity).getId();
    }
}
