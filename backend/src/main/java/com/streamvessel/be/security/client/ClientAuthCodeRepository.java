package com.streamvessel.be.security.client;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

public interface ClientAuthCodeRepository extends JpaRepository<ClientAuthCode, UUID> {

    Optional<ClientAuthCode> findByCodeHash(String codeHash);

    /**
     * Claims a code for this redemption, answering 1 exactly once per code. Unknown, already
     * redeemed and expired are all 0 — indistinguishable on purpose, since telling them apart tells
     * a caller which codes existed.
     *
     * {@code REQUIRES_NEW} so the claim commits on its own, which is why no caller of it may be
     * transactional — see "Transactions" in docs/design-notes/client-token-auth.md.
     *
     * {@code clearAutomatically} is belt-and-braces: with {@code open-in-view=false} the caller's
     * read already runs on a fresh persistence context.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying(clearAutomatically = true)
    @Query("""
            UPDATE ClientAuthCode c SET c.usedAt = :now
            WHERE c.codeHash = :codeHash AND c.usedAt IS NULL AND c.expiresAt > :now
            """)
    int claim(@Param("codeHash") String codeHash, @Param("now") Instant now);

    /**
     * Bounded, oldest-first and {@code REQUIRES_NEW} for the reasons spelled out on
     * {@link ClientAccessTokenRepository#deleteExpiredBefore}.
     *
     * Redeemed rows are swept by expiry like any other rather than deleted on use, so that
     * {@link #claim} stays the one thing deciding whether a code is still redeemable.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query(value = """
            DELETE FROM client_auth_code
            WHERE id IN (SELECT id FROM client_auth_code
                         WHERE expires_at < :cutoff
                         ORDER BY expires_at
                         FETCH FIRST :maxRows ROWS ONLY)
            """, nativeQuery = true)
    int deleteExpiredBefore(@Param("cutoff") Instant cutoff, @Param("maxRows") int maxRows);
}
