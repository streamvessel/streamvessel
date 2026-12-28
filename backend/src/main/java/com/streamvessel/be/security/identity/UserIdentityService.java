package com.streamvessel.be.security.identity;

import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.UserService;
import java.time.Clock;
import java.util.Optional;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Finds an identity provider's account by (issuer, subject), never by email: a provider's email is
 * whatever its admin typed, so matching on it could reach someone else's account. A first sign-in
 * registers an account with no email, named after the subject. See
 * docs/design-notes/user-identities.md.
 */
@Service
public class UserIdentityService {

    private final UserIdentityRepository identities;
    private final UserService users;
    private final TransactionTemplate registration;
    private final Clock clock;

    public UserIdentityService(
            UserIdentityRepository identities,
            UserService users,
            PlatformTransactionManager transactionManager,
            Clock clock) {
        this.identities = identities;
        this.users = users;
        // Its own transaction, so a lost race rolls back its account too and the re-read can run.
        this.registration = new TransactionTemplate(transactionManager);
        this.registration.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.clock = clock;
    }

    /** The account this identity signs in to, if it has signed in before. */
    public Optional<User> find(String issuer, String subject) {
        return identities.findByIssuerAndSubject(issuer, subject).flatMap(this::accountOf);
    }

    // Two reads, not a join: the security slice ITs don't scan User as an entity.
    private Optional<User> accountOf(UserIdentity identity) {
        return Optional.ofNullable(users.findById(identity.getUserId()));
    }

    /**
     * The account this identity signs in to, registered on its first sign-in. Must not be called
     * inside a transaction: it would hold a second connection, and a lost race would abort it. Works
     * like {@code UserService#resolveOrCreateByEmail}. A nameless account is named after the subject.
     */
    @Transactional(propagation = Propagation.NEVER)
    public User findOrRegister(String issuer, String subject) {
        if (issuer == null || issuer.isBlank() || subject == null || subject.isBlank()) {
            throw new IllegalArgumentException("A provider identity needs both an issuer and a subject");
        }
        if (issuer.length() > UserIdentity.ISSUER_LENGTH || subject.length() > UserIdentity.SUBJECT_LENGTH) {
            // Checked here; at the insert it would look like a lost race.
            throw new IllegalArgumentException("A provider identity's issuer or subject is too long");
        }
        Optional<UserIdentity> row = identities.findByIssuerAndSubject(issuer, subject);
        Optional<User> existing = row.flatMap(this::accountOf);
        if (existing.isPresent()) {
            return users.nameIfNameless(existing.get(), subject);
        }
        // A row whose account is gone is deleted during registration.
        UserIdentity orphan = row.orElse(null);
        try {
            return registration.execute(status -> register(issuer, subject, orphan));
        } catch (DataIntegrityViolationException raceLost) {
            // Another first sign-in won; use its account.
            return find(issuer, subject).orElseThrow(() -> raceLost);
        }
    }

    private User register(String issuer, String subject, UserIdentity orphan) {
        if (orphan != null) {
            // Otherwise it would block every future sign-in.
            identities.deleteRow(orphan.getId());
        }
        User user = users.createNewUser(null, subject, null);
        UserIdentity identity = new UserIdentity();
        identity.setIssuer(issuer);
        identity.setSubject(subject);
        identity.setUserId(user.getId());
        identity.setCreatedAt(clock.instant());
        identities.saveAndFlush(identity);
        return user;
    }
}
