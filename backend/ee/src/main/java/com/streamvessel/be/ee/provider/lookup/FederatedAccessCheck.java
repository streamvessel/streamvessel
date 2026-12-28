package com.streamvessel.be.ee.provider.lookup;

import com.streamvessel.be.ee.provider.signer.ConditionalOnBridgeMode;
import java.util.List;
import java.util.TreeSet;
import org.springframework.stereotype.Component;

/**
 * The check the trade runs before each one (ee/docs/design-notes/provider-lookup.md): the provider user
 * exists and is enabled, and has at least one policy, attached directly or through an enabled group.
 * The token names exactly those policies, so it never carries a groups claim.
 */
@Component
@ConditionalOnBridgeMode
public class FederatedAccessCheck {

    private final ProviderUserLookup lookup;

    public FederatedAccessCheck(ProviderUserLookup lookup) {
        this.lookup = lookup;
    }

    /**
     * @param username the user's provider username, the subject of their {@code user_identities} row
     * @return the user and the policies to put in the token
     * @throws FederatedAccessRevokedException when the user is gone, disabled or has no policy
     * @throws ProviderLookupFailedException when the provider's storage could not be read
     */
    public TradePermit check(String username) {
        ProviderUser user = lookup.findUser(username)
                .orElseThrow(() -> new FederatedAccessRevokedException(
                        username, FederatedAccessRevokedException.Reason.USER_GONE));
        if (!user.enabled()) {
            throw new FederatedAccessRevokedException(username, FederatedAccessRevokedException.Reason.USER_DISABLED);
        }
        TreeSet<String> policies = new TreeSet<>(user.policies());
        for (String group : user.groups()) {
            lookup.findGroup(group)
                    .filter(ProviderGroup::enabled)
                    .ifPresent(found -> policies.addAll(found.policies()));
        }
        if (policies.isEmpty()) {
            throw new FederatedAccessRevokedException(username, FederatedAccessRevokedException.Reason.NO_POLICY);
        }
        return new TradePermit(username, List.copyOf(policies));
    }
}
