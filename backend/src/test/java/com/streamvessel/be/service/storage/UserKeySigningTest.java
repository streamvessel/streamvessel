package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.awscore.exception.AwsErrorDetails;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.HeadBucketRequest;
import software.amazon.awssdk.services.s3.model.HeadBucketResponse;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.model.S3Exception;

class UserKeySigningTest {

    private final S3Client shared = mock(S3Client.class);
    private final LeasedClient live = mock(LeasedClient.class);
    private final AtomicInteger dropped = new AtomicInteger();
    private final StaticCredentialsProvider keys =
            StaticCredentialsProvider.create(AwsBasicCredentials.create("AKUSER", "secret"));

    private S3Client signing() {
        when(live.client()).thenReturn(shared);
        return UserKeySigning.signingWith(live, keys, keys, () -> 15, refused -> dropped.incrementAndGet())
                .client();
    }

    private static S3Exception refused(String code) {
        return (S3Exception) S3Exception.builder()
                .statusCode(400)
                .awsErrorDetails(AwsErrorDetails.builder().errorCode(code).build())
                .build();
    }

    @Test
    void everyRequestCarriesTheUsersKeys() {
        when(shared.headBucket(any(HeadBucketRequest.class)))
                .thenReturn(HeadBucketResponse.builder().build());

        signing().headBucket(HeadBucketRequest.builder().bucket("b").build());

        verify(shared)
                .headBucket(org.mockito.ArgumentMatchers.<HeadBucketRequest>argThat(
                        request -> request.overrideConfiguration()
                                .flatMap(override -> override.credentialsProvider())
                                .filter(provider -> provider.resolveCredentials()
                                        .accessKeyId()
                                        .equals("AKUSER"))
                                .isPresent()));
    }

    @Test
    void expiredKeysAreTradedAgainAndTheCallSentOnceMore() {
        when(shared.headBucket(any(HeadBucketRequest.class)))
                .thenThrow(refused(UserKeySigning.EXPIRED_TOKEN))
                .thenReturn(HeadBucketResponse.builder().build());

        signing().headBucket(HeadBucketRequest.builder().bucket("b").build());

        assertThat(dropped).hasValue(1);
        verify(shared, times(2)).headBucket(any(HeadBucketRequest.class));
    }

    @Test
    void aSecondExpiryIsReported() {
        when(shared.headBucket(any(HeadBucketRequest.class))).thenThrow(refused(UserKeySigning.EXPIRED_TOKEN));

        assertThatThrownBy(() -> signing()
                        .headBucket(HeadBucketRequest.builder().bucket("b").build()))
                .isInstanceOf(S3Exception.class);
        verify(shared, times(2)).headBucket(any(HeadBucketRequest.class));
    }

    @Test
    void anUploadWhoseBodyIsSpentIsNotSentAgain() {
        when(shared.putObject(any(PutObjectRequest.class), any(RequestBody.class)))
                .thenThrow(refused(UserKeySigning.EXPIRED_TOKEN));

        assertThatThrownBy(() -> signing()
                        .putObject(
                                PutObjectRequest.builder().bucket("b").key("k").build(), RequestBody.fromString("hi")))
                .isInstanceOf(S3Exception.class);
        assertThat(dropped).hasValue(1);
        verify(shared, times(1)).putObject(any(PutObjectRequest.class), any(RequestBody.class));
    }

    @Test
    void anyOtherRefusalIsLeftAlone() {
        when(shared.headBucket(any(HeadBucketRequest.class))).thenThrow(refused("AccessDenied"));

        assertThatThrownBy(() -> signing()
                        .headBucket(HeadBucketRequest.builder().bucket("b").build()))
                .isInstanceOf(S3Exception.class);
        assertThat(dropped).hasValue(0);
    }
}
