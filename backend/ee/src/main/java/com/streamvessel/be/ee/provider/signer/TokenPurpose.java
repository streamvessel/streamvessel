package com.streamvessel.be.ee.provider.signer;

/** Why a token was signed, written to the log beside it. */
public enum TokenPurpose {
    /** Traded for keys to serve a signed-in user's request. */
    USER_REQUEST,
    /** Traded for keys a scheduled job uses while the user is away. */
    BACKGROUND_JOB,
    /** Traded for Stream Vessel's own keys, which read the provider's users and groups. */
    LOOKUP
}
