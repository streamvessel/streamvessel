package com.streamvessel.be.ee.provider.federation;

import com.streamvessel.be.ee.provider.lookup.FederatedAccessCheck;
import com.streamvessel.be.ee.provider.lookup.TradePermit;
import com.streamvessel.be.ee.provider.signer.ConditionalOnBridgeMode;
import com.streamvessel.be.ee.provider.signer.TokenPurpose;
import com.streamvessel.be.ee.provider.signer.WebIdentityTokenSigner;
import com.streamvessel.be.security.identity.UserIdentity;
import com.streamvessel.be.security.identity.UserIdentityRepository;
import org.springframework.stereotype.Component;

/**
 * Bridge mode's token: the user's provider username from their identity, checked against the provider's storage before
 * every trade ({@link FederatedAccessCheck}), signed by Stream Vessel's own signer.
 */
@Component
@ConditionalOnBridgeMode
public class SignerTokenSource implements WebIdentityTokenSource {

    private final UserIdentityRepository identities;
    private final FederatedAccessCheck accessCheck;
    private final WebIdentityTokenSigner signer;

    public SignerTokenSource(
            UserIdentityRepository identities, FederatedAccessCheck accessCheck, WebIdentityTokenSigner signer) {
        this.identities = identities;
        this.accessCheck = accessCheck;
        this.signer = signer;
    }

    /**
     * Read on every trade, so an identity retired since the last one stops the next.
     *
     * @throws FederatedSignInRequiredException when the user has no identity at {@code issuer}
     */
    @Override
    public String tokenFor(long userId, String issuer, TokenPurpose purpose) {
        String username = identities
                .findByUserIdAndIssuer(userId, issuer)
                .map(UserIdentity::getSubject)
                .orElseThrow(() -> new FederatedSignInRequiredException(userId));
        TradePermit permit = accessCheck.check(username);
        return signer.sign(permit.username(), permit.policies(), purpose).token();
    }
}
