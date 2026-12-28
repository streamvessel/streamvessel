package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.PrincipalEmail;
import com.streamvessel.be.security.UserSessionAuthentication;
import com.streamvessel.be.security.identity.UserIdentityRepository;
import com.streamvessel.be.security.identity.UserIdentityService;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.UserService;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;

/**
 * On PostgreSQL with V049: an identity provider's sign-in finds its account by (issuer, subject),
 * never by email, and its session resolves by user id.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("flyway-it")
class ProviderSignInIT extends AbstractPostgresIT {

    private static final String ISSUER = "https://identity.provider.example";

    @Autowired
    private UserIdentityService identities;

    @Autowired
    private UserIdentityRepository identityRows;

    @Autowired
    private UserService userService;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private AuthService authService;

    @BeforeEach
    void clear() {
        identityRows.deleteAll();
        userRepository.deleteAll();
    }

    @AfterEach
    void signOut() {
        SecurityContextHolder.clearContext();
    }

    /**
     * The provider says this user is alice@example.com, and an account with that email exists. The
     * sign-in and its session reach a different account.
     */
    @Test
    void aProviderSignInWhoseEmailMatchesAnExistingAccountReachesADifferentAccount() {
        User alice = userService.createNewUser("alice@example.com", "Alice", null);

        User signedIn = identities.findOrRegister(ISSUER, "alice");
        SecurityContextHolder.getContext()
                .setAuthentication(UserSessionAuthentication.ofProviderIdentity(signedIn.getId()));

        assertThat(signedIn.getId()).isNotEqualTo(alice.getId());
        assertThat(authService.getUser().getId()).isEqualTo(signedIn.getId());
        assertThat(authService.getUser().getEmail()).isNull();
        assertThat(userService.getUserByEmail("alice@example.com").getId())
                .as("the address still belongs to the account that verified it")
                .isEqualTo(alice.getId());
    }

    /** Many accounts can have no email. */
    @Test
    void providerSignInsWithNoEmailEachReachTheirOwnAccount() {
        User carol = identities.findOrRegister(ISSUER, "carol");
        User dave = identities.findOrRegister(ISSUER, "dave");

        assertThat(carol.getId()).isNotEqualTo(dave.getId());
        assertThat(userRepository.findById(carol.getId()).orElseThrow().getEmail())
                .isNull();
        assertThat(userRepository.findById(dave.getId()).orElseThrow().getEmail())
                .isNull();
        assertThat(PrincipalEmail.of(UserSessionAuthentication.ofProviderIdentity(carol.getId())))
                .isEmpty();
    }

    @Test
    void theSameIdentityReachesTheSameAccountEveryTimeAndAnotherIssuerDoesNot() {
        User first = identities.findOrRegister(ISSUER, "carol");
        User again = identities.findOrRegister(ISSUER, "carol");
        User elsewhere = identities.findOrRegister("https://another-provider.example", "carol");

        assertThat(again.getId()).isEqualTo(first.getId());
        assertThat(elsewhere.getId()).isNotEqualTo(first.getId());
    }

    /** An account registered with no name, before sign-ins named it, is named on its next sign-in. */
    @Test
    void aNamelessAccountIsNamedOnItsNextSignIn() {
        User carol = identities.findOrRegister(ISSUER, "carol");
        User stored = userRepository.findById(carol.getId()).orElseThrow();
        assertThat(stored.getFirstName()).isEqualTo("carol");
        stored.setFirstName(null);
        userRepository.save(stored);

        identities.findOrRegister(ISSUER, "carol");

        assertThat(userRepository.findById(carol.getId()).orElseThrow().getFirstName())
                .isEqualTo("carol");
    }

    /** A name the user typed is kept. */
    @Test
    void aNamedAccountKeepsItsName() {
        User carol = identities.findOrRegister(ISSUER, "carol");
        User stored = userRepository.findById(carol.getId()).orElseThrow();
        stored.setFirstName("Carol");
        stored.setLastName("Jones");
        userRepository.save(stored);

        identities.findOrRegister(ISSUER, "carol");

        User after = userRepository.findById(carol.getId()).orElseThrow();
        assertThat(after.getFirstName()).isEqualTo("Carol");
        assertThat(after.getLastName()).isEqualTo("Jones");
    }

    /** Deleting the identity row retires it: the next sign-in gets a new account. */
    @Test
    void aRetiredIdentitySignsInToANewAccount() {
        User old = identities.findOrRegister(ISSUER, "carol");
        identityRows.delete(identityRows.findByIssuerAndSubject(ISSUER, "carol").orElseThrow());

        assertThat(identities.findOrRegister(ISSUER, "carol").getId()).isNotEqualTo(old.getId());
    }

    /** Concurrent first sign-ins end with one account. */
    @Test
    void concurrentFirstSignInsSettleOnOneAccount() throws Exception {
        int signIns = 4;
        ExecutorService pool = Executors.newFixedThreadPool(signIns);
        try {
            List<Callable<Long>> calls = java.util.stream.IntStream.range(0, signIns)
                    .<Callable<Long>>mapToObj(i ->
                            () -> identities.findOrRegister(ISSUER, "carol").getId())
                    .toList();
            List<Long> ids = pool.invokeAll(calls).stream()
                    .map(ProviderSignInIT::get)
                    .distinct()
                    .toList();

            assertThat(ids).hasSize(1);
            assertThat(userRepository.count()).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
    }

    private static Long get(Future<Long> future) {
        try {
            return future.get();
        } catch (Exception e) {
            throw new AssertionError(e);
        }
    }
}
