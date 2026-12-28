package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.awscore.exception.AwsErrorDetails;
import software.amazon.awssdk.core.SdkBytes;
import software.amazon.awssdk.http.SdkHttpResponse;
import software.amazon.awssdk.services.s3.model.S3Exception;

class WrongRegionTest {

    private static S3Exception refusal(
            String code, int status, String message, String body, Map<String, String> headers) {
        SdkHttpResponse.Builder http = SdkHttpResponse.builder().statusCode(status);
        headers.forEach(http::putHeader);
        return (S3Exception) S3Exception.builder()
                .statusCode(status)
                .message(message)
                .awsErrorDetails(AwsErrorDetails.builder()
                        .errorCode(code)
                        .errorMessage(message)
                        .rawResponse(body == null ? null : SdkBytes.fromUtf8String(body))
                        .sdkHttpResponse(http.build())
                        .build())
                .build();
    }

    /** A 401 AccessDenied whose message alone names the region. */
    @Test
    void readsBothRegionsFromTheMessageWhateverTheCode() {
        S3Exception e = refusal(
                "AccessDenied",
                401,
                "AccessDenied (HTTP 401): the authorization header is malformed; the region 'us-east-1' is wrong;"
                        + " expecting 'eu-cz-1'",
                null,
                Map.of());

        assertThat(WrongRegion.of(e)).contains(new RegionMismatch("us-east-1", "eu-cz-1"));
    }

    @Test
    void readsTheRegionElementOfAnAuthorizationHeaderMalformedBody() {
        S3Exception e = refusal(
                "AuthorizationHeaderMalformed",
                400,
                "The authorization header is malformed",
                "<Error><Code>AuthorizationHeaderMalformed</Code><Region>eu-west-1</Region></Error>",
                Map.of());

        assertThat(WrongRegion.of(e)).contains(new RegionMismatch(null, "eu-west-1"));
    }

    @Test
    void readsTheBucketRegionHeaderOfARedirect() {
        S3Exception e = refusal("PermanentRedirect", 301, "Moved", null, Map.of("x-amz-bucket-region", "eu-west-2"));

        assertThat(WrongRegion.expectedRegion(e)).contains("eu-west-2");
    }

    /** AWS sends the header on refusals that have nothing to do with the region. */
    @Test
    void ignoresTheBucketRegionHeaderOnAnyOtherRefusal() {
        S3Exception e = refusal("AccessDenied", 403, "Access Denied", null, Map.of("x-amz-bucket-region", "eu-west-2"));

        assertThat(WrongRegion.of(e)).isEmpty();
    }

    /** It ends up in a signature, a stored hint and a message. */
    @Test
    void refusesARegionThatIsNotAPlainName() {
        S3Exception e = refusal(
                "AuthorizationHeaderMalformed",
                400,
                "the region 'us-east-1' is wrong; expecting 'evil.example.com/x'",
                null,
                Map.of());

        assertThat(WrongRegion.of(e)).isEqualTo(Optional.empty());
    }

    /** MinIO leaves out the region it refused. */
    @Test
    void readsMinIosWordingThatNamesOnlyTheExpectedRegion() {
        S3Exception e = refusal(
                "AuthorizationHeaderMalformed",
                400,
                "The authorization header is malformed; the region is wrong; expecting 'eu-west-1'.",
                null,
                Map.of());

        assertThat(WrongRegion.of(e)).contains(new RegionMismatch(null, "eu-west-1"));
    }

    /** Oracle's S3 compatibility API drops the quotes. */
    @Test
    void readsOraclesUnquotedWording() {
        S3Exception e = refusal(
                "AuthorizationHeaderMalformed",
                400,
                "the region eu-west-1 is wrong; expecting eu-frankfurt-1; X-Amz-Date = null",
                null,
                Map.of());

        assertThat(WrongRegion.of(e)).contains(new RegionMismatch("eu-west-1", "eu-frankfurt-1"));
    }

    /** RunPod's quotes arrive as entities when a body is read without an XML parser. */
    @Test
    void readsQuotesSentAsEntities() {
        S3Exception e = refusal(
                "AccessDenied",
                401,
                "the authorization header is malformed; the region &#39;us-east-1&#39; is wrong; expecting &#39;eu-cz-1&#39;",
                null,
                Map.of());

        assertThat(WrongRegion.of(e)).contains(new RegionMismatch("us-east-1", "eu-cz-1"));
    }

    /** Without quotes a region could run on into a host name; only the whole token counts. */
    @Test
    void refusesABareRegionThatRunsOnIntoAHostName() {
        S3Exception e = refusal(
                "AuthorizationHeaderMalformed",
                400,
                "the region is wrong; expecting evil.example.com/x",
                null,
                Map.of());

        assertThat(WrongRegion.of(e)).isEmpty();
    }

    /** Swift's s3api refuses a presigned URL's region under its own code. */
    @Test
    void readsTheRegionElementOfAPresignedUrlsRefusal() {
        S3Exception e = refusal(
                "AuthorizationQueryParametersError",
                400,
                "Error parsing the X-Amz-Credential parameter",
                "<Error><Code>AuthorizationQueryParametersError</Code><Region>eu-002</Region></Error>",
                Map.of());

        assertThat(WrongRegion.expectedRegion(e)).contains("eu-002");
    }

    /** A HEAD's 400 can have any cause, and AWS and MinIO send the header on every answer. */
    @Test
    void ignoresTheHeaderOfABodilessHeadRefusal() {
        S3Exception e = refusal(null, 400, null, null, Map.of("x-amz-bucket-region", "eu-central-1"));

        assertThat(WrongRegion.of(e)).isEmpty();
    }

    /** A refusal expecting the region it was signed for is the provider's own fault: no mismatch to report. */
    @Test
    void aRefusalExpectingTheRegionItWasSignedForIsNoMismatch() {
        S3Exception e =
                refusal("AccessDenied", 401, "the region 'eu-cz-1' is wrong; expecting 'eu-cz-1'", null, Map.of());

        assertThat(WrongRegion.of(e)).isEmpty();
    }

    /** Region names are not always lowercase; a provider's own spelling is taken as it is. */
    @Test
    void acceptsAMixedCaseRegion() {
        S3Exception e = refusal(
                "AuthorizationHeaderMalformed",
                400,
                "the region 'us-east-1' is wrong; expecting 'US-East'",
                null,
                Map.of());

        assertThat(WrongRegion.of(e)).contains(new RegionMismatch("us-east-1", "US-East"));
    }
}
