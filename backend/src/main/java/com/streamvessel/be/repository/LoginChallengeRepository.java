package com.streamvessel.be.repository;

import com.streamvessel.be.repository.entity.LoginChallengeEntity;
import java.time.Instant;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Every write below runs in a transaction of its own.
 *
 * <p>{@code REQUIRES_NEW} lives here rather than on {@code LoginChallengeService} because a service
 * method calling its own annotated method goes through {@code this}, not the proxy, so the
 * annotation would silently do nothing. A repository is itself proxied, and Spring Data reads the
 * invoked interface method first — which is also why {@code saveAndFlush} is redeclared.
 * Precautionary: nothing wraps {@code LoginChallengeService} in a transaction today, so this is
 * what keeps a consumed challenge consumed if something ever does.
 */
public interface LoginChallengeRepository extends JpaRepository<LoginChallengeEntity, Long> {

    /**
     * A unique-index violation aborts the transaction it runs in, so were this to share the
     * caller's, {@code request()}'s catch would run but the commit would still throw — a 500 on a
     * double-clicked "send link".
     */
    @Override
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    <S extends LoginChallengeEntity> S saveAndFlush(S entity);

    @Query("""
            SELECT c FROM LoginChallengeEntity c
            WHERE c.email = :email AND c.consumedAt IS NULL AND c.expiresAt > :now""")
    Optional<LoginChallengeEntity> findLive(@Param("email") String email, @Param("now") Instant now);

    @Query("""
            SELECT c FROM LoginChallengeEntity c
            WHERE c.linkTokenHash = :hash AND c.consumedAt IS NULL AND c.expiresAt > :now""")
    Optional<LoginChallengeEntity> findLiveByLinkTokenHash(@Param("hash") String hash, @Param("now") Instant now);

    /**
     * Frees the single live slot the partial unique index allows.
     *
     * <p>Its own transaction is the mirror image of the insert's reason: the insert cannot see a
     * retirement that has not committed, so sharing one would block the insert on this transaction
     * while this one waits for the insert to return — a cycle Postgres cannot detect, the waiting
     * backend being idle-in-transaction rather than blocked on a lock.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("""
            UPDATE LoginChallengeEntity c SET c.consumedAt = :now
            WHERE c.email = :email AND c.consumedAt IS NULL
              AND (c.expiresAt <= :now OR c.failedAttempts >= :maxAttempts)""")
    int retireStale(@Param("email") String email, @Param("now") Instant now, @Param("maxAttempts") short maxAttempts);

    long countByEmailAndCreatedAtAfter(String email, Instant since);

    long countByClientIpAndCreatedAtAfter(String clientIp, Instant since);

    /** Across ALL rows in the window, retired included: the cap must not reset when one expires. */
    @Query("""
            SELECT COALESCE(SUM(c.failedAttempts), 0) FROM LoginChallengeEntity c
            WHERE c.email = :email AND c.createdAt > :since""")
    long countFailuresSince(@Param("email") String email, @Param("since") Instant since);

    /**
     * Atomic guard: 0 rows means the budget is spent, or the row is already gone. Committing here
     * rather than in the caller keeps a connection off the BCrypt compare that follows.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("""
            UPDATE LoginChallengeEntity c SET c.failedAttempts = c.failedAttempts + 1
            WHERE c.id = :id AND c.failedAttempts < :maxAttempts AND c.consumedAt IS NULL""")
    int spendAttempt(@Param("id") Long id, @Param("maxAttempts") short maxAttempts);

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("""
            UPDATE LoginChallengeEntity c SET c.failedAttempts = c.failedAttempts - 1
            WHERE c.id = :id AND c.failedAttempts > 0""")
    int refundAttempt(@Param("id") Long id);

    /**
     * Fresh credentials and a fresh expiry into the same row: a resend at T+9m would otherwise mail
     * a code that dies in sixty seconds. failedAttempts is deliberately left alone — that is the
     * guessing budget, and the resend cap is what bounds total lifetime. Atomic guard like
     * spendAttempt: 0 rows means the resend budget is spent, or the row is already gone.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("""
            UPDATE LoginChallengeEntity c
            SET c.codeHash = :codeHash, c.linkTokenHash = :linkTokenHash,
                c.expiresAt = :expiresAt, c.resendCount = c.resendCount + 1
            WHERE c.id = :id AND c.resendCount < :maxResends AND c.consumedAt IS NULL""")
    int reissue(
            @Param("id") Long id,
            @Param("codeHash") String codeHash,
            @Param("linkTokenHash") String linkTokenHash,
            @Param("expiresAt") Instant expiresAt,
            @Param("maxResends") int maxResends);

    /**
     * Atomic: 0 rows means a concurrent verify won the race. Consumption must also outlive the
     * caller — a rollback that un-burns the row makes the magic link replayable.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("UPDATE LoginChallengeEntity c SET c.consumedAt = :now WHERE c.id = :id AND c.consumedAt IS NULL")
    int burn(@Param("id") Long id, @Param("now") Instant now);

    /**
     * Bounded because the table is attacker-growable and this runs on a public endpoint: an
     * unbounded DELETE would hold locks and WAL for however large the backlog got, so each request
     * trims one batch instead. Native SQL because JPQL cannot express the limit.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query(nativeQuery = true, value = """
            DELETE FROM login_challenges WHERE id IN (
                SELECT id FROM login_challenges WHERE created_at < :cutoff
                ORDER BY created_at FETCH FIRST :maxRows ROWS ONLY)""")
    int deleteOlderThan(@Param("cutoff") Instant cutoff, @Param("maxRows") int maxRows);
}
