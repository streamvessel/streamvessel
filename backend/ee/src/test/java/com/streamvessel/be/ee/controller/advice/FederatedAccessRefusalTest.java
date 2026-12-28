package com.streamvessel.be.ee.controller.advice;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.controller.dto.error.CodedErrorResponse;
import com.streamvessel.be.controller.dto.error.ErrorResponse;
import com.streamvessel.be.ee.provider.federation.FederatedSignInRequiredException;
import com.streamvessel.be.ee.provider.federation.ProviderPolicyMissingException;
import com.streamvessel.be.ee.provider.lookup.FederatedAccessRevokedException;
import com.streamvessel.be.ee.provider.lookup.ProviderLookupFailedException;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import java.io.IOException;
import java.net.UnknownHostException;
import javax.net.ssl.SSLHandshakeException;
import org.junit.jupiter.api.Test;
import org.springframework.http.ResponseEntity;

/** A refusal only the provider's admin can lift is a 4xx, since the web app retries every 5xx. */
class FederatedAccessRefusalTest {

    private final FederatedRefusalAdvice advice = new FederatedRefusalAdvice();

    @Test
    void aRevokedUserIsA403() {
        assertAnswer(
                advice.revoked(new FederatedAccessRevokedException(
                        "carol", FederatedAccessRevokedException.Reason.USER_DISABLED)),
                403,
                "FederatedAccessRevoked");
    }

    @Test
    void aRefusedLookupIsA403SinceOnlyTheAdminCanFixIt() {
        assertAnswer(
                advice.lookupFailed(ProviderLookupFailedException.lookupRefused("the user list", 403, "AccessDenied")),
                403,
                "ProviderLookupRefused");
    }

    @Test
    void anUnreachableProviderIsA502StorageUnreachable() {
        assertAnswer(
                advice.lookupFailed(
                        ProviderLookupFailedException.unreachable("the user list", new IOException("refused"))),
                502,
                "StorageUnreachable");
    }

    @Test
    void anUnknownHostAndARefusedCertificateKeepTheStorageCodes() {
        assertAnswer(
                advice.lookupFailed(ProviderLookupFailedException.unreachable(
                        "the user list", new UnknownHostException("storage.internal"))),
                502,
                "UnknownHost");
        assertAnswer(
                advice.lookupFailed(ProviderLookupFailedException.unreachable(
                        "the user list", new SSLHandshakeException("bad certificate"))),
                502,
                "StorageTlsFailed");
    }

    @Test
    void aLookupHostOnAPrivateAddressNotAllowedIsA403SinceOnlyTheAdminCanFixIt() throws Exception {
        UnknownHostException refused;
        try {
            new StorageEndpointPolicy(false).dnsResolver().resolve("localhost");
            throw new AssertionError("localhost should be refused");
        } catch (StorageEndpointPolicy.RefusedHost refusedHost) {
            refused = refusedHost;
        }

        assertAnswer(
                advice.lookupFailed(ProviderLookupFailedException.unreachable(
                        "the user list", new IOException("connect failed", refused))),
                403,
                "ProviderLookupEndpointNotAllowed");
    }

    @Test
    void anAnswerTheLookupDoesNotUnderstandIsA502() {
        assertAnswer(
                advice.lookupFailed(ProviderLookupFailedException.unexpected("the group list", 200, "")),
                502,
                "ProviderLookupFailed");
    }

    @Test
    void aSignInThatEndedIsA409() {
        assertAnswer(advice.signInRequired(new FederatedSignInRequiredException(7)), 409, "FederatedSignInRequired");
    }

    @Test
    void aPolicyTheProviderNoLongerHasIsA403() {
        assertAnswer(
                advice.policyMissing(new ProviderPolicyMissingException("did not resolve")),
                403,
                "ProviderPolicyMissing");
    }

    private static void assertAnswer(ResponseEntity<ErrorResponse> answer, int status, String errorCode) {
        assertThat(answer.getStatusCode().value()).isEqualTo(status);
        assertThat(((CodedErrorResponse) answer.getBody()).getErrorCode()).isEqualTo(errorCode);
    }
}
