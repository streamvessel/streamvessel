package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.UserService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Email-login user resolution against real PostgreSQL: whether the creation really gets its own
 * transaction, and how a case-insensitive read meets the case-sensitive {@code uq_users_email}.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("flyway-it")
class UserResolutionIT extends AbstractPostgresIT {

    @Autowired
    private UserService userService;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private TransactionTemplate tx;

    @BeforeEach
    void clear() {
        userRepository.deleteAll();
    }

    /**
     * If the creation joins the caller's transaction — what a self-invoked {@code REQUIRES_NEW}
     * silently does — a later rollback takes the account with it and the user is handed a session
     * for a row that does not exist.
     */
    @Test
    void createsTheUserInItsOwnTransaction() {
        tx.executeWithoutResult(status -> {
            userService.resolveOrCreateByEmail("newcomer@example.com");
            status.setRollbackOnly();
        });

        assertThat(userRepository.findFirstByEmailIgnoreCaseOrderByIdAsc("newcomer@example.com"))
                .isPresent();
    }

    /**
     * A unique-index violation aborts the transaction it runs in, so were the insert to share the
     * caller's, every later statement — the recovering re-read included — would fail with
     * "current transaction is aborted".
     */
    @Test
    void aLostUniqueIndexRaceIsRecoveredByReReading() {
        User winner = userService.resolveOrCreateByEmail("racer@example.com");

        // The loser's state: it read before the winner committed, so it still tries to insert.
        // Wrapped in a caller transaction because that is what the violation must not abort.
        tx.executeWithoutResult(status -> assertThatCode(() -> {
                    try {
                        userRepository.saveAndFlush(sameEmailAs(winner));
                        throw new AssertionError("uq_users_email should have rejected the duplicate");
                    } catch (DataIntegrityViolationException expected) {
                        assertThat(userRepository
                                        .findFirstByEmailIgnoreCaseOrderByIdAsc("racer@example.com")
                                        .orElseThrow()
                                        .getId())
                                .isEqualTo(winner.getId());
                    }
                })
                .doesNotThrowAnyException());

        assertThat(userRepository.count()).isEqualTo(1);
    }

    private static User sameEmailAs(User winner) {
        User loser = new User();
        loser.setEmail(winner.getEmail());
        loser.setAcceptedTermsOfService(false);
        return loser;
    }

    /**
     * OAuth2 stores the provider's casing; email login normalises to lowercase. An exact-match read
     * would miss the account, and {@code uq_users_email} is on the raw value so it would not stop
     * the duplicate either.
     */
    @Test
    void reachesAnExistingMixedCaseAccountInsteadOfDuplicatingIt() {
        User existing = userService.createNewUser("Sam@Example.com", "Sam", "Taylor");

        User resolved = userService.resolveOrCreateByEmail("sam@example.com");

        assertThat(resolved.getId()).isEqualTo(existing.getId());
        assertThat(resolved.getEmail()).isEqualTo("Sam@Example.com");
        assertThat(userRepository.count()).isEqualTo(1);
    }

    /**
     * {@code uq_users_email} is case-SENSITIVE, so prod can already hold both Sam@Example.com and
     * sam@example.com. A single-result lookup raises on that pair, and since {@code getUser()}
     * gates every authenticated request the user would get 500 on the whole API with no way to log
     * in and recover. Both call sites must land on the same row, or the account reached would
     * depend on which login route was used.
     */
    @Test
    void resolvesACaseDuplicatePairDeterministicallyInsteadOfThrowing() {
        User older = userService.createNewUser("Sam@Example.com", "Sam", "Taylor");
        User newer = userService.createNewUser("sam@example.com", null, null);
        assertThat(older.getId()).isLessThan(newer.getId());

        User byEmail = userService.getUserByEmail("sam@example.com");
        User resolved = userService.resolveOrCreateByEmail("SAM@EXAMPLE.COM");

        assertThat(byEmail.getId()).isEqualTo(older.getId());
        assertThat(resolved.getId()).isEqualTo(older.getId());
        assertThat(userRepository.count()).isEqualTo(2);
    }

    /** Email login has no name source, so a first-time user lands in the onboarding gate. */
    @Test
    void firstTimeUserIsNamelessAndPendingTermsAcceptance() {
        User created = userService.resolveOrCreateByEmail("newcomer@example.com");

        assertThat(created.getId()).isNotNull();
        assertThat(created.getFirstName()).isNull();
        assertThat(created.getLastName()).isNull();
        assertThat(created.getAcceptedTermsOfService()).isFalse();
    }
}
