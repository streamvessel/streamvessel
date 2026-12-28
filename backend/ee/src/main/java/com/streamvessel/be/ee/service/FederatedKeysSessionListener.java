package com.streamvessel.be.ee.service;

import com.streamvessel.be.ee.ConditionalOnEnterprise;
import com.streamvessel.be.security.SignedInUser;
import jakarta.servlet.http.HttpSessionEvent;
import jakarta.servlet.http.HttpSessionListener;
import org.springframework.stereotype.Component;

/**
 * Drops a user's cached keys ({@link FederatedKeys#forget}) when Tomcat ends their web session,
 * including at the idle timeout. Spring Session JDBC tells no servlet listener, so code that ends a
 * session (logout, the console sign-in) also forgets the keys itself.
 */
@Component
@ConditionalOnEnterprise
public class FederatedKeysSessionListener implements HttpSessionListener {

    private final FederatedKeys federatedKeys;

    public FederatedKeysSessionListener(FederatedKeys federatedKeys) {
        this.federatedKeys = federatedKeys;
    }

    @Override
    public void sessionDestroyed(HttpSessionEvent event) {
        SignedInUser.idOf(event.getSession()).ifPresent(federatedKeys::forget);
    }
}
