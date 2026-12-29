package com.streamvessel.be.repository;

import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

public interface ConnectionShareRepository extends JpaRepository<ConnectionShareEntity, UUID> {

    /**
     * The grant insert, in a transaction of its own: a {@code uq_connection_shares_scope}
     * violation aborts the transaction it runs in, so were this to share {@code share()}'s, the
     * recovering re-read would die on "current transaction is aborted" and the losing racer
     * would 500 after all. Annotated here because self-invocation bypasses the proxy, where
     * {@code REQUIRES_NEW} would silently do nothing.
     */
    @Override
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    <S extends ConnectionShareEntity> S saveAndFlush(S entity);

    /**
     * Requires an accepted invitation, or a share the recipient made from a public link (adding it
     * was the consent), and drops one whose link has expired. This and {@link #findAllByRecipientEmail} are the only
     * recipient-side <em>reads</em>, so resolveAccess and findReceived inherit the rule here
     * rather than at call sites — a read path added later cannot forget it. Gated on
     * {@code status}, never {@code accepted_at}: a withdrawal leaves the timestamp behind, so
     * gating on it would keep access live after a decline.
     */
    @Query("""
            SELECT s FROM ConnectionShareEntity s
            WHERE s.connectionId = :connectionId AND s.recipientEmail = :recipientEmail
              AND (s.publicLinkId IS NOT NULL
                   OR EXISTS (SELECT 1 FROM ShareInvitationEntity i
                              WHERE i.connectionId = s.connectionId
                                AND i.recipientEmail = s.recipientEmail
                                AND i.status = com.streamvessel.be.repository.entity.InvitationStatus.ACCEPTED))
              AND (s.expiresAt IS NULL OR s.expiresAt > CURRENT_TIMESTAMP)""")
    List<ConnectionShareEntity> findAllByConnectionIdAndRecipientEmail(
            @Param("connectionId") UUID connectionId, @Param("recipientEmail") String recipientEmail);

    /**
     * The four columns of {@code uq_connection_shares_scope} — i.e. the row a repeat grant either
     * updates or collides with.
     *
     * <p>Deliberately <em>not</em> filtered by invitation status. It is the upsert lookup, not a
     * read of what a recipient may reach: filtered, a re-grant would miss this row, insert,
     * violate the unique constraint, and miss it again in {@code share()}'s recovery re-read —
     * whose {@code orElseThrow} would turn that into a 500. Before invitations existed this
     * threatened only a re-grant to someone who had declined; it now threatens every first
     * re-grant, since a fresh invitation leaves the pair PENDING rather than ACCEPTED — which is
     * every re-grant made before the recipient answers.
     */
    Optional<ConnectionShareEntity> findByConnectionIdAndRecipientEmailAndBucketAndKeyPrefix(
            UUID connectionId, String recipientEmail, String bucket, String keyPrefix);

    /** Requires an accepted invitation, as above. */
    @Query("""
            SELECT s FROM ConnectionShareEntity s
            WHERE s.recipientEmail = :recipientEmail
              AND (s.publicLinkId IS NOT NULL
                   OR EXISTS (SELECT 1 FROM ShareInvitationEntity i
                              WHERE i.connectionId = s.connectionId
                                AND i.recipientEmail = s.recipientEmail
                                AND i.status = com.streamvessel.be.repository.entity.InvitationStatus.ACCEPTED))
              AND (s.expiresAt IS NULL OR s.expiresAt > CURRENT_TIMESTAMP)""")
    List<ConnectionShareEntity> findAllByRecipientEmail(@Param("recipientEmail") String recipientEmail);

    /**
     * Deliberately unfiltered by acceptance — the pending listing needs exactly the read access
     * control must never use, so it is filtered instead to invitations still PENDING and
     * projected to {@link PendingShareRow}: strings and primitives, never
     * {@code ConnectionShareEntity}, so it cannot be handed to {@code toGrant} or
     * {@code ConnectionAccess} the way an accepted share's rows are. See
     * ConnectionShareRepositoryGuardTest's allowlist.
     */
    @Query("""
            SELECT new com.streamvessel.be.repository.PendingShareRow(
                    s.connectionId, s.id, s.bucket, s.keyPrefix, s.permission, s.historyAccess)
            FROM ConnectionShareEntity s
            WHERE s.recipientEmail = :recipientEmail
              AND EXISTS (SELECT 1 FROM ShareInvitationEntity i
                          WHERE i.connectionId = s.connectionId
                            AND i.recipientEmail = s.recipientEmail
                            AND i.status = com.streamvessel.be.repository.entity.InvitationStatus.PENDING)
              AND s.publicLinkId IS NULL""")
    List<PendingShareRow> findPendingByRecipientEmail(@Param("recipientEmail") String recipientEmail);

    /** How many people added each of these links, for their owner's listing: one row per link added at least once. */
    @Query("""
            SELECT new com.streamvessel.be.repository.PublicLinkAddCount(s.publicLinkId, COUNT(s))
            FROM ConnectionShareEntity s
            WHERE s.publicLinkId IN :publicLinkIds
            GROUP BY s.publicLinkId""")
    List<PublicLinkAddCount> countByPublicLinkIds(@Param("publicLinkIds") Collection<UUID> publicLinkIds);

    @Transactional
    @Modifying
    @Query("DELETE FROM ConnectionShareEntity s WHERE s.publicLinkId = :publicLinkId")
    int deleteAllByPublicLinkId(@Param("publicLinkId") UUID publicLinkId);

    /** The recipient's side of leaving: every share on the connection they added from a public link. */
    @Transactional
    @Modifying
    @Query("""
            DELETE FROM ConnectionShareEntity s
            WHERE s.connectionId = :connectionId AND s.recipientEmail = :recipientEmail
              AND s.publicLinkId IS NOT NULL""")
    int deleteAddedFromPublicLinks(
            @Param("connectionId") UUID connectionId, @Param("recipientEmail") String recipientEmail);

    List<ConnectionShareEntity> findAllByConnectionIdAndOwnerUserId(UUID connectionId, Long ownerUserId);

    /**
     * Whether the owner currently shares anything on this connection with this recipient. Not
     * filtered by invitation status: it asks what the owner has granted, not what the recipient may
     * reach, and answers only a boolean.
     */
    boolean existsByConnectionIdAndOwnerUserIdAndRecipientEmail(
            UUID connectionId, Long ownerUserId, String recipientEmail);

    /**
     * Whether anyone shares anything with this address, which lets it create an account on a server
     * closed to strangers. Not filtered by invitation status: an invitation is answered after signing in.
     */
    boolean existsByRecipientEmail(String recipientEmail);

    List<ConnectionShareEntity> findAllByOwnerUserId(Long ownerUserId);

    Optional<ConnectionShareEntity> findByIdAndOwnerUserId(UUID id, Long ownerUserId);

    /**
     * Live shares, not ledger rows: a revoke frees a slot, so the ceiling is not a lifetime wall
     * with no exit. DISTINCT because one connection with many scopes is still one connection.
     *
     * <p>Deliberately not filtered by invitation status — it is a ceiling, not a read of what a
     * recipient may reach. See ConnectionShareRepositoryGuardTest's allowlist.
     */
    @Query("""
            SELECT COUNT(DISTINCT s.connectionId) FROM ConnectionShareEntity s
            WHERE s.ownerUserId = :ownerUserId AND s.recipientEmail = :recipientEmail""")
    long countDistinctConnectionsSharedWith(
            @Param("ownerUserId") Long ownerUserId, @Param("recipientEmail") String recipientEmail);
}
