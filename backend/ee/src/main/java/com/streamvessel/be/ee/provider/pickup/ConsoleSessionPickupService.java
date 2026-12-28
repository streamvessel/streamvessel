package com.streamvessel.be.ee.provider.pickup;

import com.streamvessel.be.ee.provider.federation.FederatedConnectionService;
import com.streamvessel.be.ee.provider.lookup.FederatedAccessCheck;
import com.streamvessel.be.ee.provider.lookup.FederatedAccessRevokedException;
import com.streamvessel.be.ee.provider.lookup.ProviderLookupFailedException;
import com.streamvessel.be.ee.provider.lookup.ProviderUserLookup;
import com.streamvessel.be.ee.provider.pickup.PickupRefusedException.Refusal;
import com.streamvessel.be.ee.provider.signer.ConditionalOnBridgeMode;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.identity.UserIdentityService;
import java.time.Instant;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Signs a user in from the provider console's session (ee/docs/design-notes/console-session-pickup.md):
 * asks the provider's storage once whose session it is ({@link ConsoleSessionOwnerCheck}), refuses
 * whatever the trade's check refuses, and finds or registers the account by (provider, username).
 * The session itself is dropped here.
 */
@Slf4j
@Service
@ConditionalOnBridgeMode
public class ConsoleSessionPickupService {

    private final ConsoleSessionOwnerCheck ownerCheck;
    private final ProviderUserLookup lookup;
    private final FederatedAccessCheck accessCheck;
    private final UserIdentityService identities;
    private final FederatedConnectionService federatedConnections;

    public ConsoleSessionPickupService(
            ConsoleSessionOwnerCheck ownerCheck,
            ProviderUserLookup lookup,
            FederatedAccessCheck accessCheck,
            UserIdentityService identities,
            FederatedConnectionService federatedConnections) {
        this.ownerCheck = ownerCheck;
        this.lookup = lookup;
        this.accessCheck = accessCheck;
        this.identities = identities;
        this.federatedConnections = federatedConnections;
    }

    /**
     * Who signs in, and until when.
     *
     * @param userId   the account the console user signs in to
     * @param username the provider username, for the log
     * @param endsAt   when the Stream Vessel session must end: no later than the console session
     */
    public record PickedUpUser(long userId, String username, Instant endsAt) {}

    /**
     * @param session a console session with a session token and an expiry
     * @throws PickupRefusedException naming why nobody signs in
     */
    @Transactional(propagation = Propagation.NEVER)
    public PickedUpUser pickUp(ConsoleSession session, Instant now) {
        requireNotEnded(session.expiration(), now);
        VerifiedConsoleSession verified = ownerCheck.verify(session, now);
        String username = verified.owner();
        Instant endsAt = endOf(session.expiration(), verified.endsBy(), now);
        try {
            accessCheck.check(username);
        } catch (FederatedAccessRevokedException revoked) {
            throw PickupRefusedException.forUser(
                    Refusal.ACCESS_REVOKED, username, revoked.getReason().name(), revoked);
        } catch (ProviderLookupFailedException failed) {
            throw PickupRefusedException.forUser(
                    Refusal.PROVIDER_UNAVAILABLE, username, failed.getKind().name(), failed);
        }
        String issuer = lookup.identityIssuer();
        User user = identities.findOrRegister(issuer, username);
        federatedConnections.findOrCreate(user.getId(), issuer);
        return new PickedUpUser(user.getId(), username, endsAt);
    }

    private static void requireNotEnded(Instant end, Instant now) {
        if (!end.isAfter(now)) {
            throw new PickupRefusedException(Refusal.CONSOLE_SESSION_REFUSED, "The console session has ended");
        }
    }

    /**
     * The earlier of the page's expiry and the end the provider's storage vouches for. The page's own
     * value alone could be moved later.
     */
    private static Instant endOf(Instant posted, Instant verified, Instant now) {
        requireNotEnded(verified, now);
        return posted.isBefore(verified) ? posted : verified;
    }
}
