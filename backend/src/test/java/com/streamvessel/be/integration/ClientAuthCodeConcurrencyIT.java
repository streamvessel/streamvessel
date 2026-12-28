package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.security.client.ClientAuthCodeRepository;
import com.streamvessel.be.security.client.ClientAuthCodeService;
import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.Sha256;
import java.util.Collections;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;

/**
 * Single use of an authorization code against real PostgreSQL. The claim is one conditional UPDATE,
 * and H2's semantics for that are not Postgres's, so the unit tier cannot answer this — the same
 * reason {@code ConnectionShareConcurrencyIT} exists.
 *
 * What would go wrong without it: a code read-then-updated, or claimed under a weaker isolation
 * assumption, hands two racing callers a bearer token each from one sign-in.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("flyway-it")
class ClientAuthCodeConcurrencyIT extends AbstractPostgresIT {

    private static final long USER_ID = 909090L;
    private static final String VERIFIER = "a-verifier-long-enough-to-look-like-the-real-thing";
    private static final int RACERS = 8;

    @Autowired
    private ClientAuthCodeService service;

    @Autowired
    private ClientAuthCodeRepository repository;

    @BeforeEach
    void clean() {
        repository.deleteAll();
    }

    private static String challenge() {
        return Base64Url.encode(Sha256.bytes(VERIFIER));
    }

    @Test
    void onlyOneOfManySimultaneousRedemptionsSucceeds() throws Exception {
        String code = service.mint(USER_ID, challenge());

        CyclicBarrier startTogether = new CyclicBarrier(RACERS);
        List<Callable<Optional<Long>>> racers = Collections.nCopies(RACERS, () -> {
            startTogether.await();
            return service.redeem(code, VERIFIER);
        });

        try (ExecutorService pool = Executors.newFixedThreadPool(RACERS)) {
            List<Future<Optional<Long>>> results = pool.invokeAll(racers);

            long winners = 0;
            for (Future<Optional<Long>> result : results) {
                if (result.get().isPresent()) {
                    winners++;
                }
            }
            assertThat(winners)
                    .as("one sign-in must yield one token, however many callers race for it")
                    .isEqualTo(1);
        }
    }

    @Test
    void aCodeSpentOnAWrongVerifierCannotBeSpentAgainWithTheRightOne() {
        String code = service.mint(USER_ID, challenge());

        assertThat(service.redeem(code, "the-wrong-verifier")).isEmpty();
        // Revoke-on-failed-exchange: the claim happens before the comparison, so the first attempt
        // spends the code whether or not it could have proven ownership of it.
        assertThat(service.redeem(code, VERIFIER)).isEmpty();
    }

    @Test
    void aCodeIsRedeemableExactlyOnceInSequenceToo() {
        String code = service.mint(USER_ID, challenge());

        assertThat(service.redeem(code, VERIFIER)).contains(USER_ID);
        assertThat(service.redeem(code, VERIFIER)).isEmpty();
    }
}
