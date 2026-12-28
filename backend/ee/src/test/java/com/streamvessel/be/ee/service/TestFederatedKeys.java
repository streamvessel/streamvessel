package com.streamvessel.be.ee.service;

import com.streamvessel.be.ee.provider.federation.WebIdentityTokenSource;
import com.streamvessel.be.util.OptionalBean;
import org.springframework.beans.factory.ObjectProvider;

/** What tests of federated keys start from. */
public final class TestFederatedKeys {

    private TestFederatedKeys() {}

    /** {@code source} as the one token source an install has. */
    public static ObjectProvider<WebIdentityTokenSource> tokenSources(WebIdentityTokenSource source) {
        return OptionalBean.of(WebIdentityTokenSource.class, source);
    }

    /** The user a grant from {@link TradedKeys#userGrant} trades for. */
    public static long userIdOf(TradedKeys.Grant grant) {
        return Long.parseLong(grant.sessionName().substring(TradedKeys.USER_SESSION_PREFIX.length()));
    }
}
