package com.streamvessel.be.assistant.consent;

import com.streamvessel.be.assistant.consent.dto.ConsentDto;
import com.streamvessel.be.assistant.consent.dto.ConsentRequest;
import com.streamvessel.be.assistant.run.AssistantThreads;
import com.streamvessel.be.assistant.run.ChangeAction;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.share.ConnectionShareService;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

/**
 * "Don't ask again for this bucket". Stored only from a card still waiting for this user that
 * offers it ({@code canStoreConsent}), for a bucket that card names; never from a tool result.
 * Checked against the user's current access at every use.
 */
@Service
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
@RequiredArgsConstructor
public class ConsentService {

    private final ConsentRepository repository;
    private final AssistantThreads threads;
    private final ConnectionShareService connectionShareService;

    @Transactional(readOnly = true)
    public List<ConsentDto> list(Long userId) {
        return repository.findByUserIdOrderByCreatedAtAsc(userId).stream()
                .map(ConsentDto::of)
                .toList();
    }

    @Transactional
    public ConsentDto create(User user, ConsentRequest request) {
        ConfirmChangeArgs card = threads.waitingCard(user.getId(), request.confirmationId())
                .filter(ConfirmChangeArgs::canStoreConsent)
                .orElseThrow(ConsentNotOfferedException::new);
        if (!names(card, request.connectionId(), request.bucket())) {
            throw new ConsentNotOfferedException();
        }
        connectionShareService.resolveAccess(user, request.connectionId());
        return ConsentDto.of(repository
                .findByUserIdAndConnectionIdAndBucket(user.getId(), request.connectionId(), request.bucket())
                .orElseGet(() -> {
                    Consent consent = new Consent();
                    consent.setUserId(user.getId());
                    consent.setConnectionId(request.connectionId());
                    consent.setBucket(request.bucket());
                    consent.setCreatedAt(Instant.now());
                    return repository.save(consent);
                }));
    }

    @Transactional
    public void delete(Long userId, UUID id) {
        repository.delete(repository
                .findByIdAndUserId(id, userId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Consent not found")));
    }

    /**
     * Whether consent covers every one of {@code buckets} on the connection, and the user still
     * reaches it. A share that ended voids the consent before its row is cleaned up.
     */
    @Transactional(readOnly = true)
    public boolean covers(User user, UUID connectionId, List<String> buckets) {
        if (connectionId == null || buckets.isEmpty()) {
            return false;
        }
        for (String bucket : buckets) {
            if (bucket == null
                    || repository
                            .findByUserIdAndConnectionIdAndBucket(user.getId(), connectionId, bucket)
                            .isEmpty()) {
                return false;
            }
        }
        try {
            connectionShareService.resolveAccess(user, connectionId);
            return true;
        } catch (ResponseStatusException gone) {
            return false;
        }
    }

    /**
     * The buckets the card's change writes or removes in: a move's source and destination, a copy's
     * destination only (its source only lends files), else its one bucket.
     */
    private static boolean names(ConfirmChangeArgs card, UUID connectionId, String bucket) {
        if (!card.connection().connectionId().equals(connectionId)) {
            return false;
        }
        if (card.destination() == null) {
            return card.connection().bucket().equals(bucket);
        }
        return card.destination().bucket().equals(bucket)
                || (card.action() == ChangeAction.MOVE
                        && card.connection().bucket().equals(bucket));
    }
}
