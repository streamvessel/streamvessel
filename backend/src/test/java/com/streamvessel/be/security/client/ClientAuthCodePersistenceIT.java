package com.streamvessel.be.security.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.integration.AbstractPostgresIT;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.test.context.ActiveProfiles;

/**
 * The claim is a conditional UPDATE, and H2's semantics for one are not Postgres's, so it is
 * exercised here rather than in the unit tier. Concurrency is a separate test
 * ({@code ClientAuthCodeConcurrencyIT}); this covers the single-threaded outcomes.
 */
@SpringBootTest
@ActiveProfiles("flyway-it")
class ClientAuthCodePersistenceIT extends AbstractPostgresIT {

    @Autowired
    private ClientAuthCodeRepository repository;

    @BeforeEach
    void clean() {
        repository.deleteAll();
    }

    private ClientAuthCode code(Long userId, Instant expiresAt) {
        ClientAuthCode code = new ClientAuthCode();
        code.setUserId(userId);
        code.setCodeHash(UUID.randomUUID().toString().replace("-", "")
                + UUID.randomUUID().toString().replace("-", ""));
        code.setCodeChallenge("challenge-" + UUID.randomUUID());
        code.setCreatedAt(Instant.now().truncatedTo(ChronoUnit.MILLIS));
        code.setExpiresAt(expiresAt.truncatedTo(ChronoUnit.MILLIS));
        return code;
    }

    @Test
    void aCodeRoundTripsAndIsFoundByItsHash() {
        ClientAuthCode saved = repository.save(code(7L, Instant.now().plusSeconds(60)));

        assertThat(repository.findByCodeHash(saved.getCodeHash())).get().satisfies(found -> {
            assertThat(found.getUserId()).isEqualTo(7L);
            assertThat(found.getCodeChallenge()).isEqualTo(saved.getCodeChallenge());
            assertThat(found.getUsedAt()).isNull();
        });
    }

    @Test
    void duplicateCodeHashFailsAtTheSaveCall() {
        ClientAuthCode first = repository.save(code(1L, Instant.now().plusSeconds(60)));

        ClientAuthCode duplicate = code(2L, Instant.now().plusSeconds(60));
        duplicate.setCodeHash(first.getCodeHash());

        assertThatThrownBy(() -> repository.save(duplicate)).isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void aLiveCodeIsClaimedExactlyOnce() {
        ClientAuthCode saved = repository.save(code(1L, Instant.now().plusSeconds(60)));
        Instant now = Instant.now();

        assertThat(repository.claim(saved.getCodeHash(), now)).isEqualTo(1);
        assertThat(repository.claim(saved.getCodeHash(), now))
                .as("a second redemption of the same code must claim nothing")
                .isZero();
        assertThat(repository.findByCodeHash(saved.getCodeHash()))
                .get()
                .satisfies(found -> assertThat(found.getUsedAt()).isNotNull());
    }

    @Test
    void anExpiredCodeIsNotClaimed() {
        ClientAuthCode saved = repository.save(code(1L, Instant.now().minusSeconds(1)));

        assertThat(repository.claim(saved.getCodeHash(), Instant.now())).isZero();
    }

    @Test
    void anUnknownCodeIsNotClaimed() {
        assertThat(repository.claim("no-such-hash", Instant.now())).isZero();
    }

    @Test
    void purgeDeletesTheOldestExpiredRowsUpToTheCapAndLeavesLiveRowsAlone() {
        Instant now = Instant.now();
        ClientAuthCode newerExpired = repository.save(code(1L, now.minusSeconds(60)));
        ClientAuthCode oldestExpired = repository.save(code(1L, now.minusSeconds(120)));
        ClientAuthCode live = repository.save(code(1L, now.plusSeconds(60)));

        int deleted = repository.deleteExpiredBefore(now, 1);

        assertThat(deleted).isEqualTo(1);
        assertThat(repository.findById(oldestExpired.getId())).isEmpty();
        assertThat(repository.findById(newerExpired.getId())).isPresent();
        assertThat(repository.findById(live.getId())).isPresent();
    }
}
