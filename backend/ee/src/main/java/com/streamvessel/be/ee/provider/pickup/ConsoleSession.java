package com.streamvessel.be.ee.provider.pickup;

import java.time.Instant;

/**
 * The provider console's session as its pickup page posts it: the temporary keys the console keeps
 * in the browser. Used once to ask the provider's storage who the user is, then dropped; never
 * stored or logged.
 *
 * @param accessKeyId     the temporary access key
 * @param secretAccessKey the temporary secret key
 * @param sessionToken    the session token that goes with them
 * @param expiration      when the console session ends, as the page reports it
 */
public record ConsoleSession(String accessKeyId, String secretAccessKey, String sessionToken, Instant expiration) {

    @Override
    public String toString() {
        return "ConsoleSession[<hidden>, expiration=" + expiration + "]";
    }
}
