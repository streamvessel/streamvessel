package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.auth.credentials.AnonymousCredentialsProvider;
import software.amazon.awssdk.awscore.exception.AwsErrorDetails;
import software.amazon.awssdk.http.SdkHttpResponse;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetBucketLocationResponse;
import software.amazon.awssdk.services.s3.model.HeadBucketResponse;
import software.amazon.awssdk.services.s3.model.S3Exception;

/**
 * A presigned URL is signed for one region and the browser fetching it cannot follow a redirect,
 * so the region has to be right. Asking for it is a permission of its own that read-only keys
 * routinely lack, which is why a refusal has somewhere else to go.
 */
class BucketPresignRegionTest {

    private final S3Client client = mock(S3Client.class);

    private S3ClientProvider.ResolvedRegion resolved(Region namedByEndpoint) {
        return new S3ClientProvider.AwsBucketPresigners(AnonymousCredentialsProvider.create(), client, namedByEndpoint)
                .resolveRegion("photos");
    }

    private void locationIs(String constraint) {
        when(client.getBucketLocation(any(Consumer.class)))
                .thenReturn(GetBucketLocationResponse.builder()
                        .locationConstraint(constraint)
                        .build());
    }

    private void locationRefused() {
        when(client.getBucketLocation(any(Consumer.class))).thenThrow(accessDenied(Map.of()));
    }

    private void headAnswers(String region) {
        when(client.headBucket(any(Consumer.class)))
                .thenReturn(HeadBucketResponse.builder().bucketRegion(region).build());
    }

    private static S3Exception s3Error(int status, String code) {
        return (S3Exception) S3Exception.builder()
                .message(code)
                .statusCode(status)
                .awsErrorDetails(AwsErrorDetails.builder()
                        .errorCode(code)
                        .sdkHttpResponse(SdkHttpResponse.builder()
                                .statusCode(status)
                                .headers(Map.of())
                                .build())
                        .build())
                .build();
    }

    private static S3Exception accessDenied(Map<String, List<String>> headers) {
        return (S3Exception) S3Exception.builder()
                .statusCode(403)
                .awsErrorDetails(AwsErrorDetails.builder()
                        .errorCode("AccessDenied")
                        .sdkHttpResponse(SdkHttpResponse.builder()
                                .statusCode(403)
                                .headers(headers)
                                .build())
                        .build())
                .build();
    }

    @Test
    void asksOutrightAndTrustsTheAnswer() {
        locationIs("eu-central-1");

        S3ClientProvider.ResolvedRegion resolved = resolved(null);

        assertThat(resolved.region()).isEqualTo(Region.of("eu-central-1"));
        assertThat(resolved.confirmed())
                .as("GetBucketLocation answered, so S3 named it")
                .isTrue();
    }

    // A bucket can sit outside the region its endpoint names, so the endpoint must not win
    // over an answer. Signing eu-west-2 for a Tokyo bucket produces a link S3 rejects.
    @Test
    void prefersTheAnswerOverTheEndpointsRegion() {
        locationIs("ap-northeast-1");

        assertThat(resolved(Region.of("eu-west-2")).region()).isEqualTo(Region.of("ap-northeast-1"));
    }

    // us-east-1 answers with the legacy empty constraint rather than its own name.
    @Test
    void readsAnEmptyConstraintAsTheDefaultRegion() {
        locationIs("");

        assertThat(resolved(null).region()).isEqualTo(S3ClientProvider.DEFAULT_REGION);
    }

    // The case this exists for: keys that can read the objects but not the bucket's location.
    // A HeadBucket that succeeds names the region just as authoritatively as a refusal's header.
    @Test
    void fallsBackToTheRegionSThreeAnnouncesWhenAskingIsRefused() {
        locationRefused();
        headAnswers("ap-southeast-2");

        S3ClientProvider.ResolvedRegion resolved = resolved(null);

        assertThat(resolved.region()).isEqualTo(Region.of("ap-southeast-2"));
        assertThat(resolved.confirmed())
                .as("a successful HeadBucket names the region too")
                .isTrue();
    }

    // A refused HEAD still names the region in its headers, which is the whole discovery trick.
    @Test
    void readsTheRegionOffARefusedHead() {
        locationRefused();
        when(client.headBucket(any(Consumer.class)))
                .thenThrow(accessDenied(Map.of("x-amz-bucket-region", List.of("sa-east-1"))));

        S3ClientProvider.ResolvedRegion resolved = resolved(null);

        assertThat(resolved.region()).isEqualTo(Region.of("sa-east-1"));
        assertThat(resolved.confirmed())
                .as("the refusal's header still names it")
                .isTrue();
    }

    // A hint, not knowledge — a bucket can sit outside the region its endpoint names — so it is
    // consulted only once the two authoritative answers are unavailable, and it is a guess: never
    // safe to address an unsigned probe against.
    @Test
    void usesTheEndpointsRegionOnlyWhenNothingAnswers() {
        locationRefused();
        when(client.headBucket(any(Consumer.class))).thenThrow(accessDenied(Map.of()));

        S3ClientProvider.ResolvedRegion resolved = resolved(Region.of("eu-west-2"));

        assertThat(resolved.region()).isEqualTo(Region.of("eu-west-2"));
        assertThat(resolved.confirmed())
                .as("nothing on the wire named it — this is a guess")
                .isFalse();
    }

    // Only a permission refusal means "we may still work this out". A bucket that is gone, or a
    // key that is wrong, is the answer the caller needs — not a link that fails in the browser.
    @Test
    void letsAMissingBucketSurfaceInsteadOfSigningAGuess() {
        when(client.getBucketLocation(any(Consumer.class))).thenThrow(s3Error(404, "NoSuchBucket"));

        assertThatThrownBy(() -> resolved(Region.of("eu-west-2")))
                .isInstanceOf(S3Exception.class)
                .hasMessageContaining("NoSuchBucket");
    }

    @Test
    void letsBadCredentialsSurfaceInsteadOfSigningAGuess() {
        when(client.getBucketLocation(any(Consumer.class))).thenThrow(s3Error(403, "InvalidAccessKeyId"));

        assertThatThrownBy(() -> resolved(null))
                .isInstanceOf(S3Exception.class)
                .hasMessageContaining("InvalidAccessKeyId");
    }

    @Test
    void endsOnTheDefaultRegionWhenEvenTheEndpointNamesNone() {
        locationRefused();
        when(client.headBucket(any(Consumer.class))).thenThrow(accessDenied(Map.of()));

        S3ClientProvider.ResolvedRegion resolved = resolved(null);

        assertThat(resolved.region()).isEqualTo(S3ClientProvider.DEFAULT_REGION);
        assertThat(resolved.confirmed())
                .as("the final fallback is a guess, not an answer")
                .isFalse();
    }
}
