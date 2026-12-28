package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.repository.ConnectionShareRepository;
import com.streamvessel.be.repository.ShareInvitationRepository;
import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.InvitationStatus;
import com.streamvessel.be.repository.entity.ShareInvitationEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;

/**
 * The gating predicate itself, against real PostgreSQL: both recipient-side reads must require an
 * ACCEPTED invitation, gated on {@code status} rather than {@code accepted_at} — the withdrawal
 * case is what a mock-backed test cannot prove, since the behaviour lives inside {@code @Query}
 * text.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("flyway-it")
class ConnectionShareGatingIT extends AbstractPostgresIT {

    private static final Long OWNER_ID = 424242L;
    private static final String RECIPIENT = "gated@example.com";

    @Autowired
    private ConnectionShareRepository shareRepository;

    @Autowired
    private ShareInvitationRepository invitationRepository;

    private UUID connectionId;

    @BeforeEach
    void setUp() {
        shareRepository.deleteAll();
        invitationRepository.deleteAll();
        connectionId = UUID.randomUUID();
        seedShare();
    }

    private void seedShare() {
        ConnectionShareEntity share = new ConnectionShareEntity();
        share.setConnectionId(connectionId);
        share.setOwnerUserId(OWNER_ID);
        share.setRecipientEmail(RECIPIENT);
        share.setBucket("bucket");
        share.setKeyPrefix("");
        share.setPermission(SharePermission.READ);
        share.setCreatedAt(LocalDateTime.now());
        shareRepository.saveAndFlush(share);
    }

    private void seedInvitation(InvitationStatus status, Instant acceptedAt) {
        ShareInvitationEntity invitation = new ShareInvitationEntity();
        invitation.setConnectionId(connectionId);
        invitation.setRecipientEmail(RECIPIENT);
        invitation.setOwnerUserId(OWNER_ID);
        invitation.setStatus(status);
        invitation.setCreatedAt(Instant.now());
        invitation.setAcceptedAt(acceptedAt);
        invitationRepository.saveAndFlush(invitation);
    }

    @Test
    void noInvitationAtAllGrantsNothingOnEitherRead() {
        assertThat(shareRepository.findAllByConnectionIdAndRecipientEmail(connectionId, RECIPIENT))
                .isEmpty();
        assertThat(shareRepository.findAllByRecipientEmail(RECIPIENT)).isEmpty();
    }

    @Test
    void aPendingInvitationGrantsNothingOnEitherRead() {
        seedInvitation(InvitationStatus.PENDING, null);

        assertThat(shareRepository.findAllByConnectionIdAndRecipientEmail(connectionId, RECIPIENT))
                .isEmpty();
        assertThat(shareRepository.findAllByRecipientEmail(RECIPIENT)).isEmpty();
    }

    @Test
    void aDeclinedInvitationGrantsNothingOnEitherRead() {
        seedInvitation(InvitationStatus.DECLINED, null);

        assertThat(shareRepository.findAllByConnectionIdAndRecipientEmail(connectionId, RECIPIENT))
                .isEmpty();
        assertThat(shareRepository.findAllByRecipientEmail(RECIPIENT)).isEmpty();
    }

    @Test
    void anAcceptedInvitationGrantsAccessOnEitherRead() {
        seedInvitation(InvitationStatus.ACCEPTED, Instant.now());

        assertThat(shareRepository.findAllByConnectionIdAndRecipientEmail(connectionId, RECIPIENT))
                .hasSize(1);
        assertThat(shareRepository.findAllByRecipientEmail(RECIPIENT)).hasSize(1);
    }

    /**
     * The withdrawal case: {@code accepted_at} is never cleared on decline, so a predicate gated
     * on it rather than on {@code status} would leave access live after someone withdrew.
     */
    @Test
    void aWithdrawnInvitationGrantsNothingEvenThoughAcceptedAtIsStillSet() {
        seedInvitation(InvitationStatus.DECLINED, Instant.now());

        assertThat(shareRepository.findAllByConnectionIdAndRecipientEmail(connectionId, RECIPIENT))
                .isEmpty();
        assertThat(shareRepository.findAllByRecipientEmail(RECIPIENT)).isEmpty();
    }
}
