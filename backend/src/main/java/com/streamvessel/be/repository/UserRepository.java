package com.streamvessel.be.repository;

import com.streamvessel.be.repository.entity.User;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

public interface UserRepository extends JpaRepository<User, Long> {

    /**
     * The email-login account insert, in a transaction of its own twice over: a
     * {@code uq_users_email} violation aborts the transaction it runs in, so a shared one would
     * leave {@code UserService#resolveOrCreateByEmail}'s re-read unable to run, and a caller that
     * rolls back afterwards must not take the new account with it. Annotated here because
     * self-invocation bypasses the proxy, where {@code REQUIRES_NEW} would silently do nothing.
     */
    @Override
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    <S extends User> S saveAndFlush(S entity);

    /**
     * Case-insensitive because OAuth2 stores whatever casing the provider returned, and an exact
     * match would let email login duplicate the account.
     *
     * <p>First-by-id, not single-result: {@code uq_users_email} is case-sensitive, so a pair like
     * Sam@Example.com / sam@example.com may already exist, and a single-result query would throw
     * on it — 500 on every authenticated request, since this backs {@code getUser()}. Oldest row
     * wins, so the login route used cannot change which account is reached.
     */
    Optional<User> findFirstByEmailIgnoreCaseOrderByIdAsc(String email);

    /** Just the flag: the bearer path needs it on every request and no other field of the row. */
    @Query("select u.auditLogEnabled from User u where u.id = :userId")
    Optional<Boolean> findAuditLogEnabledById(@Param("userId") Long userId);

    @Modifying
    @Query("update User u set u.auditLogEnabled = :enabled where u.id = :userId")
    int updateAuditLogEnabled(@Param("userId") Long userId, @Param("enabled") boolean enabled);
}
