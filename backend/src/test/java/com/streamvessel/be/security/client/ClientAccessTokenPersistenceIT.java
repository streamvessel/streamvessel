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

@SpringBootTest
@ActiveProfiles("flyway-it")
class ClientAccessTokenPersistenceIT extends AbstractPostgresIT {

    @Autowired
    private ClientAccessTokenRepository repository;

    @BeforeEach
    void clean() {
        repository.deleteAll();
    }

    private ClientAccessToken token(Long userId, Instant expiresAt) {
        ClientAccessToken token = new ClientAccessToken();
        token.setUserId(userId);
        token.setTokenHash(UUID.randomUUID().toString().replace("-", "")
                + UUID.randomUUID().toString().replace("-", ""));
        token.setCreatedAt(Instant.now().truncatedTo(ChronoUnit.MILLIS));
        token.setExpiresAt(expiresAt.truncatedTo(ChronoUnit.MILLIS));
        return token;
    }

    @Test
    void aTokenRoundTripsAndIsFoundByItsHash() {
        ClientAccessToken saved = repository.save(token(7L, Instant.now().plus(30, ChronoUnit.DAYS)));

        assertThat(repository.findByTokenHash(saved.getTokenHash())).get().satisfies(found -> {
            assertThat(found.getUserId()).isEqualTo(7L);
            assertThat(found.getRevokedAt()).isNull();
        });
    }

    @Test
    void duplicateTokenHashFailsAtTheSaveCall() {
        ClientAccessToken first = repository.save(token(1L, Instant.now().plus(30, ChronoUnit.DAYS)));

        ClientAccessToken duplicate = token(2L, Instant.now().plus(30, ChronoUnit.DAYS));
        duplicate.setTokenHash(first.getTokenHash());

        assertThatThrownBy(() -> repository.save(duplicate)).isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void purgeDeletesTheOldestExpiredRowsUpToTheCapAndLeavesLiveRowsAlone() {
        Instant now = Instant.now();
        ClientAccessToken newerExpired = repository.save(token(1L, now.minus(1, ChronoUnit.DAYS)));
        ClientAccessToken oldestExpired = repository.save(token(1L, now.minus(2, ChronoUnit.DAYS)));
        ClientAccessToken live = repository.save(token(1L, now.plus(1, ChronoUnit.DAYS)));

        int deleted = repository.deleteExpiredBefore(now, 1);

        assertThat(deleted).isEqualTo(1);
        assertThat(repository.findById(oldestExpired.getId())).isEmpty();
        assertThat(repository.findById(newerExpired.getId())).isPresent();
        assertThat(repository.findById(live.getId())).isPresent();
    }
}
