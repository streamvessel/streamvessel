package com.streamvessel.be.controller.dto.settings;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.NotifyStatus;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.repository.entity.ShareRecipientEntity;
import com.streamvessel.be.service.share.GrantedShare;
import com.streamvessel.be.service.share.InvitationMail;
import java.lang.reflect.RecordComponent;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.Arrays;
import java.util.EnumSet;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;

/**
 * The guard against telling a sharer who has an account.
 *
 * <p>The e2e test compares the two grant responses' field sets and null-ness, which catches a
 * field that is present for one address and absent for the other — but not a re-added
 * {@code recipientRegistered}, which would be present and non-null on both rows and sail through.
 * An allowlist of the record's components is what actually stops the oracle coming back, and it
 * fails the build rather than a review.
 */
class ConnectionShareDtoTest {

    /** Every field the owner may see about a grant. Adding one is a deliberate act. */
    private static final Set<String> ALLOWED = Set.of(
            "shareId",
            "connectionId",
            "recipientEmail",
            "bucket",
            "keyPrefix",
            "permission",
            // What the owner set, as the level is.
            "history",
            "createdAt",
            // Our own sending history, not a fact about the recipient.
            "notifiedAt",
            "notifyStatus",
            // Limits filled by the owner's own sends only, never the recipient's cap across owners.
            "invitationResendAvailableAt",
            "invitationEmailWithheld",
            // The deliberate exception: a fact about the recipient, but a safe one. Accepting is
            // an affirmative act, so it cannot enumerate anyone the way recipientRegistered could,
            // and it is stamped once and never cleared, so a later decline never surfaces through
            // it either.
            "acceptedAt",
            // Set only on a share the recipient made by adding the owner's public link: like
            // acceptedAt an affirmative act of theirs, and the owner's own link, so it enumerates
            // no one. The visitor is told before adding that the owner will see them.
            "publicLinkId",
            // When an Upload only person's newest file arrived: a file in the owner's own storage,
            // which the owner could see by opening the folder. Recorded only for Upload only.
            "lastUploadAt");

    @Test
    void exposesNothingAboutTheRecipientBeyondWhatTheOwnerSupplied() {
        Set<String> components = Arrays.stream(ConnectionShareDto.class.getRecordComponents())
                .map(RecordComponent::getName)
                .collect(Collectors.toSet());

        assertThat(components)
                .as("a new field on this DTO must not answer anything about the recipient — "
                        + "recipientRegistered made this endpoint an account-existence oracle")
                .isEqualTo(ALLOWED);
    }

    @Test
    void carriesNoDeclineState() {
        Set<String> components = Arrays.stream(ConnectionShareDto.class.getRecordComponents())
                .map(RecordComponent::getName)
                .collect(Collectors.toSet());

        // A decline is the recipient's; surfacing it would be a slower, human-gated oracle and
        // would invite re-grant retaliation.
        assertThat(components).noneMatch(name -> name.toLowerCase().contains("declin"));
    }

    /**
     * SENDING is a claim in flight; notifyStatusOf collapses it so an owner polling during a send
     * never observes it, the same rule releaseClaim applies to the stored value.
     */
    @Test
    void sendingWithNoNotifiedAtReadsAsPending() {
        assertThat(dtoFor(NotifyStatus.SENDING, null).notifyStatus()).isEqualTo(ShareNotifyStatus.PENDING);
    }

    @Test
    void sendingWithANotifiedAtReadsAsSent() {
        Instant notifiedAt = Instant.parse("2026-01-01T00:00:00Z");
        assertThat(dtoFor(NotifyStatus.SENDING, notifiedAt).notifyStatus()).isEqualTo(ShareNotifyStatus.SENT);
    }

    @Test
    void everyOtherStatusPassesThroughUnchanged() {
        for (NotifyStatus status : EnumSet.complementOf(EnumSet.of(NotifyStatus.SENDING))) {
            assertThat(dtoFor(status, null).notifyStatus().name())
                    .as(status.name())
                    .isEqualTo(status.name());
        }
    }

    private static ConnectionShareDto dtoFor(NotifyStatus notifyStatus, Instant notifiedAt) {
        ConnectionShareEntity share = new ConnectionShareEntity();
        share.setId(UUID.randomUUID());
        share.setConnectionId(UUID.randomUUID());
        share.setRecipientEmail("recipient@test.com");
        share.setBucket("bucket");
        share.setKeyPrefix("");
        share.setPermission(SharePermission.READ);
        share.setCreatedAt(LocalDateTime.now());

        ShareRecipientEntity recipient = new ShareRecipientEntity();
        recipient.setNotifyStatus(notifyStatus);
        recipient.setNotifiedAt(notifiedAt);

        return ConnectionShareDto.fromGranted(
                new GrantedShare(share, recipient, InvitationMail.NOT_DUE, null), java.util.Optional.empty(), false);
    }
}
