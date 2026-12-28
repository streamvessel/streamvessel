package com.streamvessel.be.service.share;

import com.streamvessel.be.repository.ShareInvitationRepository;
import com.streamvessel.be.repository.entity.InvitationStatus;
import com.streamvessel.be.repository.entity.ShareInvitationEntity;
import com.streamvessel.be.util.LogThrottle;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.slf4j.event.Level;
import org.springframework.stereotype.Service;

/**
 * Every write to a {@code share_invitations} row goes through here: whether a grant creates,
 * re-offers or leaves untouched the (connection, recipient) pair's consent, and whether the
 * recipient's answer sticks. See spec §2.
 */
@Service
@Slf4j
@RequiredArgsConstructor
public class ShareInvitationService {

    private static final Duration CEILING_REFUSAL_LOG_INTERVAL = Duration.ofMinutes(1);

    private final ShareInvitationRepository invitationRepository;
    private final ShareProperties properties;
    private final Clock clock;

    private final LogThrottle ceilingRefusalLog = new LogThrottle(CEILING_REFUSAL_LOG_INTERVAL);

    /**
     * Inserts a pending invitation, or silently re-offers a declined one (only a resend mails a
     * re-offer, see {@link #reofferIfDeclined}).
     *
     * @return whether this call inserted a fresh row
     */
    public boolean grant(Long ownerUserId, UUID connectionId, String recipientEmail) {
        int max = properties.maxInvitationsPerPair();
        Optional<Boolean> inserted =
                invitationRepository.offer(ownerUserId, connectionId, recipientEmail, clock.instant(), max);
        if (inserted.isEmpty()) {
            warnIfCeilingSpent(ownerUserId, connectionId, recipientEmail, max);
            return false;
        }
        return inserted.get();
    }

    /**
     * Re-offers a declined invitation before the owner resends it. Does nothing when the pair has
     * no invitation (a share added from a public link needs none) or it is pending or accepted.
     */
    public void reofferIfDeclined(UUID connectionId, String recipientEmail) {
        // One statement whatever the pair's state, so a resend takes the same path for a declined
        // pair as for any other.
        invitationRepository.reoffer(connectionId, recipientEmail, (short) properties.maxInvitationsPerPair());
    }

    public Optional<ShareInvitationEntity> find(UUID connectionId, String recipientEmail) {
        return invitationRepository.findByConnectionIdAndRecipientEmail(connectionId, recipientEmail);
    }

    /** @return whether an invitation was matched and accepted — false for a DECLINED or absent one */
    public boolean accept(UUID connectionId, String recipientEmail) {
        return invitationRepository.accept(connectionId, recipientEmail, clock.instant()) == 1;
    }

    /** @return whether an invitation existed to decline */
    public boolean decline(UUID connectionId, String recipientEmail) {
        return invitationRepository.decline(connectionId, recipientEmail, clock.instant()) == 1;
    }

    /** When this pair first accepted, or null if they never have — for the owner's own listing. */
    public Instant acceptedAtOf(UUID connectionId, String recipientEmail) {
        return find(connectionId, recipientEmail)
                .map(ShareInvitationEntity::getAcceptedAt)
                .orElse(null);
    }

    public List<ShareInvitationEntity> findAllForOwner(Long ownerUserId) {
        return invitationRepository.findAllByOwnerUserId(ownerUserId);
    }

    public List<ShareInvitationEntity> findAllForConnection(UUID connectionId) {
        return invitationRepository.findAllByConnectionId(connectionId);
    }

    /** Must never log the recipient's address (spec §7). */
    private void warnIfCeilingSpent(Long ownerUserId, UUID connectionId, String recipientEmail, int max) {
        invitationRepository
                .findByConnectionIdAndRecipientEmail(connectionId, recipientEmail)
                .filter(row -> row.getStatus() == InvitationStatus.DECLINED && row.getInvitationCount() >= max)
                .ifPresent(row -> ceilingRefusalLog.log(
                        log,
                        clock.instant(),
                        Level.WARN,
                        "Re-invitation refused by the per-pair ceiling (ownerUserId={}, connectionId={})",
                        ownerUserId,
                        connectionId));
    }
}
