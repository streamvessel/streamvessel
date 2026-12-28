package com.streamvessel.be.repository;

import com.streamvessel.be.repository.entity.ShareInvitationEntity;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

public interface ShareInvitationRepository extends JpaRepository<ShareInvitationEntity, UUID> {

    Optional<ShareInvitationEntity> findByConnectionIdAndRecipientEmail(UUID connectionId, String recipientEmail);

    /** For the owner's granted-shares listing, so {@code acceptedAt} can ride along per pair. */
    List<ShareInvitationEntity> findAllByOwnerUserId(Long ownerUserId);

    /** As above, narrowed to one connection. */
    List<ShareInvitationEntity> findAllByConnectionId(UUID connectionId);

    /**
     * True: inserted. False: re-offered a declined row. Empty: left as it was. REQUIRES_NEW: it
     * must outlive a rollback of the share.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Query(nativeQuery = true, value = """
            INSERT INTO share_invitations
                (id, connection_id, recipient_email, owner_user_id, status, created_at, invitation_count)
            VALUES (gen_random_uuid(), :connectionId, :recipientEmail, :ownerUserId, 'PENDING', :now, 1)
            ON CONFLICT (connection_id, recipient_email) DO UPDATE
                SET status = 'PENDING',
                    invitation_count = share_invitations.invitation_count + 1,
                    responded_at = NULL
                WHERE share_invitations.status = 'DECLINED'
                  AND share_invitations.invitation_count < :max
            RETURNING invitation_count = 1""")
    Optional<Boolean> offer(
            @Param("ownerUserId") Long ownerUserId,
            @Param("connectionId") UUID connectionId,
            @Param("recipientEmail") String recipientEmail,
            @Param("now") Instant now,
            @Param("max") int max);

    /**
     * The re-offer half of {@link #offer} without the insert: flips a DECLINED row back to PENDING
     * under the same per-pair ceiling, and leaves every other row, or none, alone.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("""
            UPDATE ShareInvitationEntity i
            SET i.status = com.streamvessel.be.repository.entity.InvitationStatus.PENDING,
                i.invitationCount = i.invitationCount + 1,
                i.respondedAt = NULL
            WHERE i.connectionId = :connectionId AND i.recipientEmail = :recipientEmail
              AND i.status = com.streamvessel.be.repository.entity.InvitationStatus.DECLINED
              AND i.invitationCount < :max""")
    int reoffer(
            @Param("connectionId") UUID connectionId,
            @Param("recipientEmail") String recipientEmail,
            @Param("max") short max);

    /**
     * {@code status IN} is load-bearing: without it, accepting a DECLINED invitation would make
     * this a {@code restore} under another name — the verb this design removes.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("""
            UPDATE ShareInvitationEntity i
            SET i.status = com.streamvessel.be.repository.entity.InvitationStatus.ACCEPTED,
                i.acceptedAt = COALESCE(i.acceptedAt, :now),
                i.respondedAt = :now
            WHERE i.connectionId = :connectionId AND i.recipientEmail = :recipientEmail
              AND i.status IN (com.streamvessel.be.repository.entity.InvitationStatus.PENDING,
                                com.streamvessel.be.repository.entity.InvitationStatus.ACCEPTED)""")
    int accept(
            @Param("connectionId") UUID connectionId,
            @Param("recipientEmail") String recipientEmail,
            @Param("now") Instant now);

    /**
     * No status filter at all: 1 row means the invitation exists and is now declined, 0 means there
     * is none — one statement can answer 204 or 404 with no follow-up read for a concurrent grant to
     * race into. {@code acceptedAt} is deliberately not cleared.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("""
            UPDATE ShareInvitationEntity i
            SET i.status = com.streamvessel.be.repository.entity.InvitationStatus.DECLINED,
                i.respondedAt = :now
            WHERE i.connectionId = :connectionId AND i.recipientEmail = :recipientEmail""")
    int decline(
            @Param("connectionId") UUID connectionId,
            @Param("recipientEmail") String recipientEmail,
            @Param("now") Instant now);
}
