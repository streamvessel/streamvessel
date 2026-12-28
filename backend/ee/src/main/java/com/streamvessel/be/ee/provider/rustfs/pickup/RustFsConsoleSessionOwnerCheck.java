package com.streamvessel.be.ee.provider.rustfs.pickup;

import com.streamvessel.be.ee.provider.lookup.ProviderLookupFailedException;
import com.streamvessel.be.ee.provider.pickup.ConsoleSession;
import com.streamvessel.be.ee.provider.pickup.ConsoleSessionOwnerCheck;
import com.streamvessel.be.ee.provider.pickup.PickupRefusedException;
import com.streamvessel.be.ee.provider.pickup.PickupRefusedException.Refusal;
import com.streamvessel.be.ee.provider.pickup.VerifiedConsoleSession;
import com.streamvessel.be.ee.provider.rustfs.lookup.RustFsLookup;
import com.streamvessel.be.ee.provider.signer.ConditionalOnBridgeMode;
import java.time.Duration;
import java.time.Instant;
import org.springframework.stereotype.Component;

/**
 * RustFS's console session check: {@code account/info} names the owner, RustFS's user list says
 * whether they may sign in, and the token's claims say whether the keys are the whole session.
 *
 * Only a listed user signs in: never the root user (unless the install names it), a service account, another sign-in's temporary
 * keys (an OpenID console user), a name RustFS does not know, or Stream Vessel's own lookup subject.
 * The list is read before the user, since RustFS answers a service account's user-info with a 500.
 */
@Component
@ConditionalOnBridgeMode
public class RustFsConsoleSessionOwnerCheck implements ConsoleSessionOwnerCheck {

    /** The longest a console session lasts: the console asks for 12 hours, and RustFS caps a session there. */
    private static final Duration LONGEST_CONSOLE_SESSION = Duration.ofHours(12);

    private final ConsoleAccountLookup accountLookup;
    private final RustFsLookup lookup;
    private final WholeConsoleSessionCheck wholeSessionCheck;

    public RustFsConsoleSessionOwnerCheck(
            ConsoleAccountLookup accountLookup, RustFsLookup lookup, WholeConsoleSessionCheck wholeSessionCheck) {
        this.accountLookup = accountLookup;
        this.lookup = lookup;
        this.wholeSessionCheck = wholeSessionCheck;
    }

    @Override
    public VerifiedConsoleSession verify(ConsoleSession session, Instant now) {
        String owner = accountLookup.accountOf(session);
        try {
            if (RustFsLookup.LOOKUP_SUBJECT.equals(owner) || !lookup.userNames().contains(owner)) {
                throw PickupRefusedException.forUser(
                        Refusal.NOT_A_CONSOLE_USER, owner, "not a listed provider user", null);
            }
        } catch (ProviderLookupFailedException failed) {
            throw PickupRefusedException.forUser(
                    Refusal.PROVIDER_UNAVAILABLE, owner, failed.getKind().name(), failed);
        }
        Instant inToken = wholeSessionCheck.requireWholeSessionOf(owner, session);
        Instant longest = now.plus(LONGEST_CONSOLE_SESSION);
        return new VerifiedConsoleSession(owner, inToken.isBefore(longest) ? inToken : longest);
    }
}
