package com.streamvessel.be.service.share;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.ConnectionShareRepository;
import com.streamvessel.be.repository.ShareRecipientRepository;
import com.streamvessel.be.repository.entity.ShareRecipientEntity;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class ShareRecipientServiceTest {

    private static final UUID CONNECTION_ID = UUID.randomUUID();
    private static final Long OWNER_ID = 1L;
    private static final String RECIPIENT = "r@test.com";

    private final ShareRecipientRepository recipientRepository = mock(ShareRecipientRepository.class);
    private final ConnectionShareRepository shareRepository = mock(ConnectionShareRepository.class);
    private final ShareProperties properties = new ShareProperties(10, 25, 5, 5, 500, 5, 100);
    private final Clock clock = Clock.fixed(Instant.parse("2026-08-28T10:00:00Z"), ZoneOffset.UTC);
    private final ShareRecipientService service =
            new ShareRecipientService(recipientRepository, shareRepository, properties, clock);

    @Test
    void createsTheLedgerRowOnAFirstGrant() {
        when(recipientRepository.findByConnectionIdAndRecipientEmail(CONNECTION_ID, RECIPIENT))
                .thenReturn(Optional.empty());
        when(recipientRepository.saveAndFlush(any())).thenAnswer(i -> i.getArgument(0));

        ShareRecipientEntity row = service.record(OWNER_ID, CONNECTION_ID, RECIPIENT);

        assertThat(row.getRecipientEmail()).isEqualTo(RECIPIENT);
        assertThat(row.getOwnerUserId()).isEqualTo(OWNER_ID);
        assertThat(row.getCreatedAt()).isEqualTo(Instant.parse("2026-08-28T10:00:00Z"));
    }

    @Test
    void reusesAnExistingRowWithoutWriting() {
        ShareRecipientEntity existing = new ShareRecipientEntity();
        when(recipientRepository.findByConnectionIdAndRecipientEmail(CONNECTION_ID, RECIPIENT))
                .thenReturn(Optional.of(existing));

        assertThat(service.record(OWNER_ID, CONNECTION_ID, RECIPIENT)).isSameAs(existing);
        verify(recipientRepository, never()).saveAndFlush(any());
    }

    @Test
    void refusesPastThePerOwnerCeilingAndWritesNothing() {
        when(recipientRepository.countByOwnerUserIdAndCreatedAtAfter(anyLong(), any()))
                .thenReturn(10L);

        assertThatThrownBy(() -> service.record(OWNER_ID, CONNECTION_ID, RECIPIENT))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        verify(recipientRepository, never()).saveAndFlush(any());
    }

    @Test
    void refusesPastTheLiveConnectionsPerRecipientCeiling() {
        when(shareRepository.countDistinctConnectionsSharedWith(OWNER_ID, RECIPIENT))
                .thenReturn(25L);

        assertThatThrownBy(() -> service.record(OWNER_ID, CONNECTION_ID, RECIPIENT))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        verify(recipientRepository, never()).saveAndFlush(any());
    }

    @Test
    void anExistingPairIsNotChargedTheNewRecipientCeiling() {
        when(recipientRepository.countByOwnerUserIdAndCreatedAtAfter(anyLong(), any()))
                .thenReturn(10L);
        when(recipientRepository.findByConnectionIdAndRecipientEmail(CONNECTION_ID, RECIPIENT))
                .thenReturn(Optional.of(new ShareRecipientEntity()));

        assertThat(service.record(OWNER_ID, CONNECTION_ID, RECIPIENT)).isNotNull();
    }

    @Test
    void adoptsTheWinnerWhenTwoFirstGrantsRace() {
        ShareRecipientEntity winner = new ShareRecipientEntity();
        when(recipientRepository.findByConnectionIdAndRecipientEmail(CONNECTION_ID, RECIPIENT))
                .thenReturn(Optional.empty(), Optional.of(winner));
        when(recipientRepository.saveAndFlush(any()))
                .thenThrow(new DataIntegrityViolationException("uq_share_recipients"));

        assertThat(service.record(OWNER_ID, CONNECTION_ID, RECIPIENT)).isSameAs(winner);
    }

    @Test
    void rethrowsAViolationTheReReadCannotExplain() {
        when(recipientRepository.findByConnectionIdAndRecipientEmail(CONNECTION_ID, RECIPIENT))
                .thenReturn(Optional.empty());
        when(recipientRepository.saveAndFlush(any())).thenThrow(new DataIntegrityViolationException("something else"));

        assertThatThrownBy(() -> service.record(OWNER_ID, CONNECTION_ID, RECIPIENT))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void fiveResendsInsideTheWindowUseUpTheDayAndSayWhenItLifts() {
        ShareRecipientEntity row = new ShareRecipientEntity();
        row.setInvitationResendWindowStart(clock.instant().minus(Duration.ofHours(2)));
        row.setInvitationResendCount((short) 5);

        assertThat(service.resendLimitReached(row)).contains(clock.instant().plus(Duration.ofHours(22)));
    }

    @Test
    void anEndedWindowAndAnUnusedOneLeaveResendFree() {
        ShareRecipientEntity ended = new ShareRecipientEntity();
        ended.setInvitationResendWindowStart(clock.instant().minus(Duration.ofDays(1)));
        ended.setInvitationResendCount((short) 5);
        ShareRecipientEntity partly = new ShareRecipientEntity();
        partly.setInvitationResendWindowStart(clock.instant().minus(Duration.ofHours(1)));
        partly.setInvitationResendCount((short) 4);

        assertThat(service.resendLimitReached(ended)).isEmpty();
        assertThat(service.resendLimitReached(partly)).isEmpty();
        assertThat(service.resendLimitReached(new ShareRecipientEntity())).isEmpty();
    }
}
