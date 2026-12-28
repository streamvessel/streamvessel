package com.streamvessel.be.recording.oauth;

import java.util.UUID;

/**
 * Runs one provider API call for one connection with a valid access token. A 401 refreshes once and
 * retries; a second 401 means the grant no longer reaches what it was granted for, which only a new
 * sign-in fixes, so it answers the provider's reauthorize error as well.
 */
public abstract class OAuthApiClient<A> {

    private final OAuthTokenService<?> tokens;
    private final A api;

    protected OAuthApiClient(OAuthTokenService<?> tokens, A api) {
        this.tokens = tokens;
        this.api = api;
    }

    /** Whether the provider answered 401 to the token. */
    protected abstract boolean isUnauthorized(RuntimeException failure);

    public <T> T call(UUID connectionId, ApiCall<A, T> call) {
        String token = tokens.accessToken(connectionId);
        try {
            return call.apply(api, token);
        } catch (RuntimeException e) {
            if (!isUnauthorized(e)) {
                throw e;
            }
        }
        String renewed = tokens.refresh(connectionId, token);
        try {
            return call.apply(api, renewed);
        } catch (RuntimeException e) {
            if (isUnauthorized(e)) {
                throw tokens.reauthorize(connectionId);
            }
            throw e;
        }
    }

    /** {@link #call} for a call that answers nothing. */
    public void run(UUID connectionId, ApiAction<A> action) {
        call(connectionId, (api, token) -> {
            action.apply(api, token);
            return null;
        });
    }

    @FunctionalInterface
    public interface ApiCall<A, T> {
        T apply(A api, String token);
    }

    @FunctionalInterface
    public interface ApiAction<A> {
        void apply(A api, String token);
    }
}
