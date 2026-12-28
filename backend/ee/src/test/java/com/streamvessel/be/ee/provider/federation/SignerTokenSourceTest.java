package com.streamvessel.be.ee.provider.federation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.ee.provider.lookup.FederatedAccessCheck;
import com.streamvessel.be.ee.provider.lookup.FederatedAccessRevokedException;
import com.streamvessel.be.ee.provider.lookup.TradePermit;
import com.streamvessel.be.ee.provider.signer.SignedToken;
import com.streamvessel.be.ee.provider.signer.TokenPurpose;
import com.streamvessel.be.ee.provider.signer.WebIdentityTokenSigner;
import com.streamvessel.be.security.identity.UserIdentity;
import com.streamvessel.be.security.identity.UserIdentityRepository;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;

class SignerTokenSourceTest {

    private static final String ISSUER = "https://s3.provider.test";

    private final UserIdentityRepository identities = mock(UserIdentityRepository.class);
    private final FederatedAccessCheck accessCheck = mock(FederatedAccessCheck.class);
    private final WebIdentityTokenSigner signer = mock(WebIdentityTokenSigner.class);
    private final SignerTokenSource source = new SignerTokenSource(identities, accessCheck, signer);

    @Test
    void signsForTheUsersProviderUsernameWithThePoliciesTheCheckAllows() {
        when(identities.findByUserIdAndIssuer(7L, ISSUER)).thenReturn(Optional.of(identity("carol")));
        when(accessCheck.check("carol")).thenReturn(new TradePermit("carol", List.of("sv-reader")));
        when(signer.sign("carol", List.of("sv-reader"), TokenPurpose.BACKGROUND_JOB))
                .thenReturn(new SignedToken("signed", "jti", Instant.now()));

        assertThat(source.tokenFor(7, ISSUER, TokenPurpose.BACKGROUND_JOB)).isEqualTo("signed");
    }

    @Test
    void aUserWithNoIdentityAtTheIssuerMustSignInAgain() {
        when(identities.findByUserIdAndIssuer(7L, ISSUER)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> source.tokenFor(7, ISSUER, TokenPurpose.USER_REQUEST))
                .isInstanceOf(FederatedSignInRequiredException.class);
        verifyNoInteractions(accessCheck, signer);
    }

    @Test
    void nothingIsSignedForAUserTheProviderRefuses() {
        when(identities.findByUserIdAndIssuer(7L, ISSUER)).thenReturn(Optional.of(identity("erin")));
        when(accessCheck.check("erin"))
                .thenThrow(new FederatedAccessRevokedException(
                        "erin", FederatedAccessRevokedException.Reason.USER_DISABLED));

        assertThatThrownBy(() -> source.tokenFor(7, ISSUER, TokenPurpose.USER_REQUEST))
                .isInstanceOf(FederatedAccessRevokedException.class);
        verifyNoInteractions(signer);
    }

    private static UserIdentity identity(String subject) {
        UserIdentity identity = new UserIdentity();
        identity.setIssuer(ISSUER);
        identity.setSubject(subject);
        identity.setUserId(7L);
        return identity;
    }
}
