package com.streamvessel.be.webex;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.recording.oauth.OAuthTokenService;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.service.account.ConnectionDeletedEvent;
import com.streamvessel.be.webex.token.WebexTokenService;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** The webhook of a deleted Webex connection goes only once the delete has committed. */
class WebexConnectionListenerTest {

    private static final UUID CONNECTION = UUID.fromString("11111111-2222-3333-4444-555555555555");

    private final S3ConnectionRepository connections = mock(S3ConnectionRepository.class);
    private final WebexTokenService tokens = mock(WebexTokenService.class);
    private final WebexWebhooks webhooks = mock(WebexWebhooks.class);
    private final OAuthTokenService.Held<WebexKind> held =
            new OAuthTokenService.Held<>(WebexKind.PERSONAL, "a", "r", false);

    private WebexConnectionListener listener(boolean webhooksOn) {
        WebexProperties properties = new WebexProperties(
                "cid",
                "secret",
                List.of(),
                webhooksOn ? "https://be.test/be/webex/webhook" : null,
                webhooksOn ? "server-secret" : null);
        return new WebexConnectionListener(connections, properties, tokens, webhooks);
    }

    private static ConnectionDeletedEvent deleted() {
        return new ConnectionDeletedEvent(1L, CONNECTION);
    }

    @AfterEach
    void clear() {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.clearSynchronization();
        }
    }

    @Test
    void noWebexCallRunsInsideTheDeletesTransaction() {
        when(tokens.held(CONNECTION)).thenReturn(Optional.of(held));
        when(tokens.accessToken(held)).thenReturn("fresh");
        TransactionSynchronizationManager.initSynchronization();

        listener(true).onConnectionDeleted(deleted());

        verify(tokens, never()).accessToken(org.mockito.ArgumentMatchers.<OAuthTokenService.Held<WebexKind>>any());
        verifyNoInteractions(webhooks);
        for (TransactionSynchronization sync : TransactionSynchronizationManager.getSynchronizations()) {
            sync.afterCommit();
        }
        verify(webhooks).unregister(CONNECTION, "fresh");
    }

    @Test
    void aFailedRefreshAfterTheCommitIsOnlyLogged() {
        when(tokens.held(CONNECTION)).thenReturn(Optional.of(held));
        when(tokens.accessToken(held)).thenThrow(new IllegalStateException("token endpoint down"));

        listener(true).onConnectionDeleted(deleted());

        verifyNoInteractions(webhooks);
    }

    @Test
    void withoutWebhooksNothingIsRead() {
        listener(false).onConnectionDeleted(deleted());

        verifyNoInteractions(tokens, webhooks);
    }

    @Test
    void aConnectionThatStillExistsIsLeftAlone() {
        when(connections.existsById(CONNECTION)).thenReturn(true);

        listener(true).onConnectionDeleted(deleted());

        verifyNoInteractions(tokens, webhooks);
    }
}
