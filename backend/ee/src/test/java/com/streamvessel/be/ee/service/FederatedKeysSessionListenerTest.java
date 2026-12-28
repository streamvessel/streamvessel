package com.streamvessel.be.ee.service;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import com.streamvessel.be.security.UserSessionAuthentication;
import jakarta.servlet.http.HttpSessionEvent;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;

/** MockMvc never ends a session through the container, so the listener is called directly. */
class FederatedKeysSessionListenerTest {

    private final FederatedKeys federatedKeys = mock(FederatedKeys.class);
    private final FederatedKeysSessionListener listener = new FederatedKeysSessionListener(federatedKeys);

    @Test
    void aSignedInSessionThatEndsDropsItsUsersKeys() {
        var session = new MockHttpSession();
        UserSessionAuthentication.ofProviderIdentity(42L).bindTo(session);
        SecurityContextHolder.clearContext();

        listener.sessionDestroyed(new HttpSessionEvent(session));

        verify(federatedKeys).forget(42L);
    }

    @Test
    void aSessionNobodySignedInToDropsNothing() {
        listener.sessionDestroyed(new HttpSessionEvent(new MockHttpSession()));

        verifyNoInteractions(federatedKeys);
    }

    @Test
    void aSessionWithAnEmptySecurityContextDropsNothing() {
        var session = new MockHttpSession();
        session.setAttribute(
                HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY,
                SecurityContextHolder.createEmptyContext());

        listener.sessionDestroyed(new HttpSessionEvent(session));

        verifyNoInteractions(federatedKeys);
    }
}
