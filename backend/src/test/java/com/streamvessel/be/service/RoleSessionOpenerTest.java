package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.service.RoleSessionOpener.StsTarget;
import com.streamvessel.be.service.storage.StorageException;
import java.net.UnknownHostException;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.awscore.exception.AwsErrorDetails;
import software.amazon.awssdk.core.exception.SdkClientException;
import software.amazon.awssdk.core.exception.SdkException;
import software.amazon.awssdk.services.sts.model.StsException;

class RoleSessionOpenerTest {

    private static final String ROLE = "arn:aws:iam::123456789012:role/SV";

    private static SdkException sts(String errorCode, int status) {
        return StsException.builder()
                .awsErrorDetails(AwsErrorDetails.builder().errorCode(errorCode).build())
                .statusCode(status)
                .message(errorCode)
                .build();
    }

    private static String codeFor(SdkException raised) {
        return RoleSessionOpener.translate(raised, StsTarget.NAMED_STS_ENDPOINT).getErrorCode();
    }

    @Test
    void aRefusedTrustPolicyIsAssumeRoleDenied() {
        assertThat(codeFor(sts("AccessDenied", 403))).isEqualTo(RoleSessionOpener.ASSUME_ROLE_DENIED);
        assertThat(codeFor(sts("AccessDeniedException", 403))).isEqualTo(RoleSessionOpener.ASSUME_ROLE_DENIED);
    }

    @Test
    void anArnStsWillNotParseIsInvalidRoleArn() {
        assertThat(codeFor(sts("ValidationError", 400))).isEqualTo(RoleSessionOpener.INVALID_ROLE_ARN);
        assertThat(codeFor(sts("MalformedPolicyDocument", 400))).isEqualTo(RoleSessionOpener.INVALID_ROLE_ARN);
    }

    @Test
    void aRejectedKeyPairKeepsTheS3SpellingSoItStillNamesTheAccessKey() {
        assertThat(codeFor(sts("InvalidClientTokenId", 403))).isEqualTo("InvalidAccessKeyId");
    }

    @Test
    void anythingElseIsPassedThroughUntranslated() {
        assertThat(codeFor(sts("RegionDisabledException", 403))).isEqualTo("RegionDisabledException");
    }

    @Test
    void aServiceFailureKeepsItsHttpStatus() {
        StorageException translated =
                RoleSessionOpener.translate(sts("AccessDenied", 403), StsTarget.NAMED_STS_ENDPOINT);

        assertThat(translated.getKind()).isEqualTo(StorageException.Kind.SERVICE);
        assertThat(translated.getStatusCode()).isEqualTo(403);
    }

    @Test
    void anUnreachableStsHostIsAClientFailureFlaggedAsSuch() {
        StorageException translated = RoleSessionOpener.translate(
                SdkClientException.create("boom", new UnknownHostException("sts.mycompany.local")),
                StsTarget.NAMED_STS_ENDPOINT);

        assertThat(translated.getKind()).isEqualTo(StorageException.Kind.CLIENT);
        assertThat(translated.isUnknownHost()).isTrue();
    }

    /** STS throttles with a 400; it must still read as a 429, which the web app waits out. */
    @Test
    void throttlingIsA429() {
        assertThat(RoleSessionOpener.translate(sts("Throttling", 400), StsTarget.NAMED_STS_ENDPOINT)
                        .getStatusCode())
                .isEqualTo(429);
    }

    /** Off AWS with none named, STS is asked at the storage endpoint, which is then what did not answer. */
    @Test
    void anUnansweredStorageEndpointIsTheStoragesFailureButItsRefusalIsStss() {
        StorageException unanswered = RoleSessionOpener.translate(
                SdkClientException.create("boom", new UnknownHostException("minio.local")),
                StsTarget.STS_AT_STORAGE_ENDPOINT);
        StorageException refused =
                RoleSessionOpener.translate(sts("AccessDenied", 403), StsTarget.STS_AT_STORAGE_ENDPOINT);

        assertThat(unanswered.getFailedService()).isEqualTo(StorageException.FailedService.STORAGE);
        assertThat(refused.getFailedService()).isEqualTo(StorageException.FailedService.STS);
    }

    /** AWS's own STS is no field of the user's: an unanswered call is STS's, with no field to fix. */
    @Test
    void anUnansweredAwsStsIsStssWithNoField() {
        StorageException unanswered = RoleSessionOpener.translate(
                SdkClientException.create("boom", new UnknownHostException("sts.amazonaws.com")), StsTarget.AWS_STS);

        assertThat(unanswered.getFailedService()).isEqualTo(StorageException.FailedService.STS);
        assertThat(RoleSessionOpener.fieldOf(unanswered)).isNull();
    }

    /** A failure at a separate STS endpoint says it was STS's, so it can name the STS endpoint or the role. */
    @Test
    void aFailureAtANamedStsEndpointIsMarkedAsStss() {
        StorageException unreachable = RoleSessionOpener.translate(
                SdkClientException.create("boom", new UnknownHostException("sts.mycompany.local")),
                StsTarget.NAMED_STS_ENDPOINT);
        StorageException refused = RoleSessionOpener.translate(sts("AccessDenied", 403), StsTarget.NAMED_STS_ENDPOINT);

        assertThat(unreachable.getFailedService()).isEqualTo(StorageException.FailedService.STS);
        assertThat(RoleSessionOpener.fieldOf(unreachable)).isEqualTo("stsEndpoint");
        assertThat(refused.getFailedService()).isEqualTo(StorageException.FailedService.STS);
        assertThat(RoleSessionOpener.fieldOf(refused)).isEqualTo("roleArn");
    }

    @Test
    void aRejectedKeyPairNamesNoRoleField() {
        assertThat(RoleSessionOpener.fieldOf(
                        RoleSessionOpener.translate(sts("InvalidClientTokenId", 403), StsTarget.NAMED_STS_ENDPOINT)))
                .isNull();
    }

    @Test
    void aStorageFailureNamesNoRoleField() {
        assertThat(RoleSessionOpener.fieldOf(StorageException.client(true, "no such host", null)))
                .isNull();
    }

    @Test
    void anotherClientFailureIsNotMistakenForABadHostname() {
        StorageException translated =
                RoleSessionOpener.translate(SdkClientException.create("timed out"), StsTarget.NAMED_STS_ENDPOINT);

        assertThat(translated.isUnknownHost()).isFalse();
        assertThat(translated.getErrorCode()).isNull();
    }

    /** STS's own text says what is missing, the trust policy or the key's permission. */
    @Test
    void theRefusalCarriesStsOwnMessage() {
        SdkException refused = StsException.builder()
                .awsErrorDetails(AwsErrorDetails.builder()
                        .errorCode("AccessDenied")
                        .errorMessage("User is not authorized to perform: sts:AssumeRole")
                        .build())
                .statusCode(403)
                .build();

        assertThat(RoleSessionOpener.translate(refused, StsTarget.NAMED_STS_ENDPOINT)
                        .providerError()
                        .message())
                .isEqualTo("User is not authorized to perform: sts:AssumeRole");
    }
}
