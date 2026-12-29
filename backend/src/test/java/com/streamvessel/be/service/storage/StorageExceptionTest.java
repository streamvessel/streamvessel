package com.streamvessel.be.service.storage;

import static com.streamvessel.be.service.storage.OwnerAccountRefusals.ARN_REFUSAL;
import static com.streamvessel.be.service.storage.OwnerAccountRefusals.MASKED_REFUSAL;
import static com.streamvessel.be.service.storage.OwnerAccountRefusals.refusal;
import static org.assertj.core.api.Assertions.assertThat;

import java.net.UnknownHostException;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import software.amazon.awssdk.awscore.exception.AwsErrorDetails;
import software.amazon.awssdk.services.s3.model.S3Exception;

class StorageExceptionTest {

    @Test
    void isNotImplemented_trueForHttp501() {
        assertThat(StorageException.service("NotImplemented", 501, "x", null).isNotImplemented())
                .isTrue();
    }

    @Test
    void isNotImplemented_trueForXNotImplementedErrorCode() {
        // Some S3-compatible backends (e.g. StorageGRID) use XNotImplemented regardless of status.
        assertThat(StorageException.service("XNotImplemented", 500, "x", null).isNotImplemented())
                .isTrue();
    }

    @Test
    void isNotImplemented_falseForAccessDenied() {
        assertThat(StorageException.service("AccessDenied", 403, "x", null).isNotImplemented())
                .isFalse();
    }

    @Test
    void isNotImplemented_falseForClientError() {
        assertThat(StorageException.client(true, "unknown host", null).isNotImplemented())
                .isFalse();
    }

    @Test
    void summary_serviceErrorNamesCodeStatusAndMessage() {
        assertThat(StorageException.service("InvalidArgument", 400, "Credential access key has length 64", null)
                        .summary())
                .isEqualTo("InvalidArgument (HTTP 400): Credential access key has length 64");
    }

    @Test
    void summary_clientErrorNamesTheInnermostCause() {
        Exception root = new UnknownHostException("bucket.example.invalid");
        Exception sdk = new RuntimeException("Unable to execute HTTP request", new RuntimeException("wrapper", root));

        assertThat(StorageException.client(true, "Unable to execute HTTP request", sdk)
                        .summary())
                .isEqualTo("Unable to execute HTTP request [root: UnknownHostException: bucket.example.invalid]");
    }

    @Test
    void summary_clientErrorWithoutNestedCauseIsJustTheMessage() {
        assertThat(StorageException.client(false, "timed out", new RuntimeException("timed out"))
                        .summary())
                .isEqualTo("timed out");
    }

    @Test
    void summary_serviceErrorWithoutCodeShowsOnlyTheStatus() {
        assertThat(StorageException.service(null, 403, "Forbidden", null).summary())
                .isEqualTo("HTTP 403: Forbidden");
    }

    @Test
    void summary_providerTextCannotStartANewLogLine() {
        assertThat(StorageException.service("Oops", 400, "bad\r\n2026-10-13 ERROR forged", null)
                        .summary())
                .isEqualTo("Oops (HTTP 400): bad 2026-10-13 ERROR forged");
    }

    @Test
    void providerError_isTheProvidersOwnWordsWithoutWhatTheSdkAppends() {
        S3Exception sdk = (S3Exception) S3Exception.builder()
                .statusCode(400)
                .requestId("req-1")
                .awsErrorDetails(AwsErrorDetails.builder()
                        .errorCode("InvalidArgument")
                        .errorMessage("Credential access key has length 64, should be 32")
                        .serviceName("S3")
                        .build())
                .numAttempts(1)
                .build();

        assertThat(V2StorageGateway.toServiceException(sdk).providerError())
                .isEqualTo(new ProviderError(400, "Credential access key has length 64, should be 32"));
    }

    @Test
    void providerError_hasNoMessageWhenTheProviderSentNone() {
        S3Exception sdk = (S3Exception) S3Exception.builder()
                .statusCode(400)
                .awsErrorDetails(AwsErrorDetails.builder().serviceName("S3").build())
                .build();

        assertThat(V2StorageGateway.toServiceException(sdk).providerError()).isEqualTo(new ProviderError(400, null));
    }

    @Test
    void providerError_isNullForAFailureTheProviderNeverAnswered() {
        assertThat(StorageException.client(true, "no such host", null).providerError())
                .isNull();
    }

    @Test
    void withOwnerAccountMasked_masksBothMessagesAndKeepsWhatWasRefused() {
        RegionMismatch mismatch = new RegionMismatch("us-east-1", "eu-west-1");
        StorageException original = StorageException.service(
                "AccessDenied", 403, ARN_REFUSAL + " (Service: S3, Status Code: 403)", ARN_REFUSAL, null, mismatch);

        StorageException masked = original.withOwnerAccountMasked();

        assertThat(masked.providerError()).isEqualTo(new ProviderError(403, MASKED_REFUSAL));
        assertThat(masked.getMessage()).doesNotContain("123456789012").doesNotContain("streamvessel-app");
        assertThat(masked.getErrorCode()).isEqualTo("AccessDenied");
        assertThat(masked.getStatusCode()).isEqualTo(403);
        assertThat(masked.getRegionMismatch()).isEqualTo(mismatch);
        assertThat(original.providerError().message()).isEqualTo(ARN_REFUSAL);
    }

    /** A recipient's copy still says STS failed, so it still names the role's own field. */
    @Test
    void withOwnerAccountMasked_keepsWhichServiceFailed() {
        StorageException refused = StorageException.service(
                        "AssumeRoleDenied", 403, "denied", "not authorized", null, null)
                .fromSts(true);

        assertThat(refused.withOwnerAccountMasked().getFailedService()).isEqualTo(StorageException.FailedService.STS);
        assertThat(refused.withOwnerAccountMasked().isStsEndpointNamed()).isTrue();
        assertThat(StorageException.client(true, "no such host", null).getFailedService())
                .isEqualTo(StorageException.FailedService.STORAGE);
    }

    @Test
    void withOwnerAccountMasked_logsTheProvidersFullText() {
        StorageException original = refusal();

        assertThat(original.withOwnerAccountMasked().summary()).isEqualTo(original.summary());
    }

    @Test
    void withOwnerAccountMasked_leavesAClientFailureAsItIs() {
        StorageException unreachable = StorageException.client(true, "unknown host", null);

        assertThat(unreachable.withOwnerAccountMasked()).isSameAs(unreachable);
    }

    /** A code, where there is one, outranks the status; a HEAD's refusal has no code. */
    @ParameterizedTest
    @CsvSource(
            nullValues = "null",
            value = {"NoSuchBucket, 404, true", "null, 404, true", "NoSuchKey, 404, false"})
    void isNoSuchBucket_readsTheCodeBeforeTheStatus(String code, int status, boolean expected) {
        assertThat(StorageException.service(code, status, "m", null).isNoSuchBucket())
                .isEqualTo(expected);
    }

    @ParameterizedTest
    @CsvSource(
            nullValues = "null",
            value = {"AccessDenied, 403, true", "null, 403, true", "InvalidAccessKeyId, 403, false"})
    void isAccessDenied_readsTheCodeBeforeTheStatus(String code, int status, boolean expected) {
        assertThat(StorageException.service(code, status, "m", null).isAccessDenied())
                .isEqualTo(expected);
    }

    @Test
    void aRefusedKeyTradeIsNoDenialByTheStorage() {
        assertThat(StorageException.service("AccessDenied", 403, "m", null)
                        .fromSts(false)
                        .isAccessDenied())
                .isFalse();
    }

    @Test
    void aClientFailureIsNoBucketRefusal() {
        StorageException unreachable = StorageException.client(StorageException.ClientCause.UNREACHABLE, "m", null);

        assertThat(unreachable.isNoSuchBucket()).isFalse();
        assertThat(unreachable.isAccessDenied()).isFalse();
    }

    @Test
    void theNamesAStorageGaveForItsOwnerAreMaskedThroughEveryCopy() {
        StorageException refusal = StorageException.service(
                        "AuthorizationFailure", 403, "acme.blob.example.test refused acme", null)
                .namingOwner(List.of("acme", "acme.blob.example.test"));

        assertThat(refusal.getMessage()).contains("acme");
        assertThat(refusal.withOwnerAccountMasked().getMessage()).doesNotContain("acme");
        assertThat(refusal.fromSts(false).withOwnerAccountMasked().getMessage()).doesNotContain("acme");
    }
}
