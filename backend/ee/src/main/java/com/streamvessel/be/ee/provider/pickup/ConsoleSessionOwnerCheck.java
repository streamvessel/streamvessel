package com.streamvessel.be.ee.provider.pickup;

import java.time.Instant;

/**
 * Asks the provider's storage whose console session this is, and refuses a session that may not sign
 * in. Each provider implements it in its own package (RustFS: {@code provider/rustfs/pickup/}). See
 * ee/docs/design-notes/console-session-pickup.md.
 */
public interface ConsoleSessionOwnerCheck {

    /**
     * @throws PickupRefusedException {@code CONSOLE_SESSION_REFUSED} when the provider's storage
     *                                refuses the session, {@code NOT_A_CONSOLE_USER} when its owner
     *                                may not sign in from the console, {@code NOT_A_CONSOLE_SESSION}
     *                                when the keys are narrower than the owner, {@code
     *                                PROVIDER_UNAVAILABLE} when the storage cannot be asked
     */
    VerifiedConsoleSession verify(ConsoleSession session, Instant now);
}
