package com.streamvessel.be.assistant.consent;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.assistant.consent.dto.ConsentRequest;
import com.streamvessel.be.assistant.run.AssistantThreads;
import com.streamvessel.be.assistant.run.ChangeAction;
import com.streamvessel.be.assistant.run.ConfirmCardVersioning;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.share.ConnectionShareService;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class ConsentServiceTest {

    private static final UUID CONNECTION = UUID.fromString("11111111-1111-1111-1111-111111111111");

    private final ConsentRepository repository = mock(ConsentRepository.class);
    private final AssistantThreads threads = mock(AssistantThreads.class);
    private final ConnectionShareService shares = mock(ConnectionShareService.class);
    private final ConsentService service = new ConsentService(repository, threads, shares);
    private final User user = new User();

    @BeforeEach
    void setUp() {
        user.setId(42L);
        when(repository.save(any())).thenAnswer(call -> call.getArgument(0));
        when(repository.findByUserIdAndConnectionIdAndBucket(any(), any(), any()))
                .thenReturn(Optional.empty());
    }

    private void waiting(boolean canStoreConsent, ChangeAction action) {
        when(threads.waitingCard(42L, "conf-1"))
                .thenReturn(Optional.of(ConfirmChangeArgs.builder()
                        .confirmationId("conf-1")
                        .toolCallId("c1")
                        .action(action)
                        .connection(new ConfirmChangeArgs.ChangePlace(CONNECTION, "store", "photos"))
                        .destination(new ConfirmChangeArgs.ChangePlace(CONNECTION, "store", "archive"))
                        .keys(List.of("a"))
                        .objects(1L)
                        .versioning(ConfirmCardVersioning.NEVER_ON)
                        .canStoreConsent(canStoreConsent)
                        .build()));
    }

    @Test
    void consentIsStoredForABucketTheWaitingCardNames() {
        waiting(true, ChangeAction.MOVE);

        assertThat(service.create(user, new ConsentRequest("conf-1", CONNECTION, "photos"))
                        .bucket())
                .isEqualTo("photos");
        assertThat(service.create(user, new ConsentRequest("conf-1", CONNECTION, "archive"))
                        .bucket())
                .isEqualTo("archive");
    }

    /** A CREATE card, or one for a write beyond the bucket on screen, never offers consent. */
    @Test
    void aCardThatDoesNotOfferConsentIsRefused() {
        waiting(false, ChangeAction.CREATE);

        assertThatThrownBy(() -> service.create(user, new ConsentRequest("conf-1", CONNECTION, "photos")))
                .isInstanceOf(ConsentNotOfferedException.class);
        verify(repository, never()).save(any());
    }

    @Test
    void aBucketTheCardDoesNotNameIsRefused() {
        waiting(true, ChangeAction.DELETE);

        assertThatThrownBy(() -> service.create(user, new ConsentRequest("conf-1", CONNECTION, "private")))
                .isInstanceOf(ConsentNotOfferedException.class);
    }

    @Test
    void aConfirmationThatIsNotWaitingIsRefused() {
        when(threads.waitingCard(42L, "conf-1")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.create(user, new ConsentRequest("conf-1", CONNECTION, "photos")))
                .isInstanceOf(ConsentNotOfferedException.class);
    }

    @Test
    void consentForAShareThatEndedCoversNothing() {
        when(repository.findByUserIdAndConnectionIdAndBucket(42L, CONNECTION, "photos"))
                .thenReturn(Optional.of(new Consent()));
        when(shares.resolveAccess(user, CONNECTION)).thenThrow(new ResponseStatusException(HttpStatus.NOT_FOUND));

        assertThat(service.covers(user, CONNECTION, List.of("photos"))).isFalse();
    }

    @Test
    void aMoveIsCoveredOnlyWhenBothBucketsAre() {
        when(repository.findByUserIdAndConnectionIdAndBucket(42L, CONNECTION, "photos"))
                .thenReturn(Optional.of(new Consent()));

        assertThat(service.covers(user, CONNECTION, List.of("photos"))).isTrue();
        assertThat(service.covers(user, CONNECTION, List.of("photos", "archive")))
                .isFalse();
    }

    /** A copy only lends files from its source: consent goes to the bucket it writes in. */
    @Test
    void aCopysSourceBucketCannotBeGivenConsent() {
        waiting(true, ChangeAction.OVERWRITE);

        assertThatThrownBy(() -> service.create(user, new ConsentRequest("conf-1", CONNECTION, "photos")))
                .isInstanceOf(ConsentNotOfferedException.class);
        assertThat(service.create(user, new ConsentRequest("conf-1", CONNECTION, "archive"))
                        .bucket())
                .isEqualTo("archive");
    }
}
