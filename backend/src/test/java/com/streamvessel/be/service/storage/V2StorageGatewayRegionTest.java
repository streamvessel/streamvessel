package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.ByteArrayInputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.http.AbortableInputStream;
import software.amazon.awssdk.http.ExecutableHttpRequest;
import software.amazon.awssdk.http.HttpExecuteRequest;
import software.amazon.awssdk.http.HttpExecuteResponse;
import software.amazon.awssdk.http.SdkHttpClient;
import software.amazon.awssdk.http.SdkHttpRequest;
import software.amazon.awssdk.http.SdkHttpResponse;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.S3Configuration;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

/**
 * A custom endpoint whose buckets live in regions of their own, refusing a request signed for any
 * other with the provider's own words: an eu-cz-1 refusal, a 401
 * {@code AccessDenied}. The real SDK signs every request, so what is asserted is the region each
 * one was actually signed for.
 */
class V2StorageGatewayRegionTest {

    private static final URI ENDPOINT = URI.create("https://storage.example.com");
    private static final Pattern SCOPE = Pattern.compile("Credential=[^/]+/\\d{8}/([^/]+)/s3/");

    private final Provider provider = new Provider();
    private final List<S3Presigner> presigners = new ArrayList<>();
    private final S3Client s3 = S3Client.builder()
            .httpClient(provider)
            .region(Region.US_EAST_1)
            .endpointOverride(ENDPOINT)
            .forcePathStyle(true)
            .credentialsProvider(credentials())
            .build();

    @AfterEach
    void close() {
        s3.close();
        presigners.forEach(S3Presigner::close);
    }

    @Test
    void listBucketsIsRetriedInTheRegionTheRefusalNamesAndTheServiceRegionIsRemembered() {
        provider.serviceRegion = "eu-cz-1";
        RegionHints hints = RegionHints.inMemory();
        V2StorageGateway gateway = gateway(true, hints);

        assertThat(gateway.listBuckets()).extracting(BucketInfo::name).containsExactly("photos");

        assertThat(provider.signedRegions()).containsExactly("us-east-1", "eu-cz-1");
        assertThat(hints.regionFor(null)).contains("eu-cz-1");
    }

    @Test
    void aBucketIsCorrectedOnceAndThenSignedForStraightAway() {
        provider.bucketRegions.put("photos", "eu-cz-1");
        RegionHints hints = RegionHints.inMemory();
        V2StorageGateway gateway = gateway(true, hints);

        gateway.listPage("photos", "", "/", 1000, null);
        gateway.listPage("photos", "", "/", 1000, null);

        assertThat(provider.signedRegions()).containsExactly("us-east-1", "eu-cz-1", "eu-cz-1");
        assertThat(hints.knows("photos")).isTrue();
    }

    @Test
    void bucketsOfOneConnectionInDifferentRegionsAreEachCorrected() {
        provider.bucketRegions.put("photos", "eu-cz-1");
        provider.bucketRegions.put("logs", "eu-de-2");
        RegionHints hints = RegionHints.inMemory();
        V2StorageGateway gateway = gateway(true, hints);

        gateway.listPage("photos", "", "/", 1000, null);
        gateway.listPage("logs", "", "/", 1000, null);

        assertThat(hints.regionFor("photos")).contains("eu-cz-1");
        assertThat(hints.regionFor("logs")).contains("eu-de-2");
    }

    @Test
    void aStaleHintIsReplacedByTheRegionItWasRefusedFor() {
        provider.bucketRegions.put("photos", "eu-de-2");
        RegionHints hints = RegionHints.inMemory();
        hints.learned("photos", "eu-cz-1");

        gateway(true, hints).listPage("photos", "", "/", 1000, null);

        assertThat(provider.signedRegions()).containsExactly("eu-cz-1", "eu-de-2");
        assertThat(hints.regionFor("photos")).contains("eu-de-2");
    }

    /** The browser fetches the link, so a wrong region would only ever fail there. */
    @Test
    void aPresignedLinkIsSignedForTheBucketsRegionFoundOutFirst() {
        provider.bucketRegions.put("photos", "eu-cz-1");
        RegionHints hints = RegionHints.inMemory();

        String url = gateway(true, hints).presignGet("photos", "a.jpg", 5, null, null);

        assertThat(url).contains("%2Feu-cz-1%2Fs3%2F");
        assertThat(provider.requests)
                .allSatisfy(request -> assertThat(request.query()).contains("location"));
        assertThat(hints.knows("photos")).isTrue();
    }

    /** A streamed body cannot be sent twice, so the region is found out before it is spent. */
    @Test
    void aStreamedUploadIsSentOnceSignedForTheBucketsRegion() {
        provider.bucketRegions.put("photos", "eu-cz-1");
        byte[] body = "hello".getBytes(StandardCharsets.UTF_8);

        gateway(true, RegionHints.inMemory())
                .putObject(
                        "photos",
                        "a.txt",
                        new ByteArrayInputStream(body),
                        ObjectAttributes.ofContentType("text/plain"),
                        body.length);

        // The probe's refusal is the answer; it is not retried.
        assertThat(provider.requests).extracting(Seen::method).containsExactly("GET", "PUT");
        assertThat(provider.signedRegions()).containsExactly("us-east-1", "eu-cz-1");
    }

    /** A spent stream cannot be retried, but the region its refusal named is there for the next attempt. */
    @Test
    void aStreamedUploadRefusedUnderAStaleHintTeachesTheRegionForTheNextAttempt() {
        provider.bucketRegions.put("photos", "eu-cz-1");
        RegionHints hints = RegionHints.inMemory();
        hints.learned("photos", "eu-de-2");
        V2StorageGateway gateway = gateway(true, hints);
        byte[] body = "hello".getBytes(StandardCharsets.UTF_8);

        assertThatThrownBy(() -> gateway.putObject(
                        "photos",
                        "a.txt",
                        new ByteArrayInputStream(body),
                        ObjectAttributes.ofContentType("text/plain"),
                        body.length))
                .isInstanceOf(StorageException.class);
        gateway.putObject(
                "photos",
                "a.txt",
                new ByteArrayInputStream(body),
                ObjectAttributes.ofContentType("text/plain"),
                body.length);

        assertThat(provider.signedRegions()).containsExactly("eu-de-2", "eu-cz-1");
        assertThat(hints.regionFor("photos")).contains("eu-cz-1");
    }

    /**
     * A refusal that names no region says nothing about the signature: the guess is kept, so the
     * same gateway does not ask again, but never stored as the bucket's region.
     */
    @Test
    void aProbeRefusedForAnotherReasonIsAskedOnceAndStoresNothing() {
        provider.locationNotImplemented = true;
        List<String> stored = new ArrayList<>();
        RegionHints hints = new RegionHints(null, Map.of(), (bucket, region) -> stored.add(bucket + "=" + region));
        V2StorageGateway gateway = gateway(true, hints);

        gateway.presignGet("photos", "a.jpg", 5, null, null);
        gateway.presignGet("photos", "b.jpg", 5, null, null);

        assertThat(provider.requests).hasSize(1);
        assertThat(stored).isEmpty();
    }

    /**
     * As on AWS: the probe is accepted under any region, so being accepted proves nothing, and the
     * region it answers is what the link must be signed for, once a bucket call confirms it.
     */
    @Test
    void aProbeAcceptedAnywhereTeachesTheRegionItAnswersOnceConfirmed() {
        provider.bucketRegions.put("photos", "eu-cz-1");
        provider.locationInAnyRegion = true;
        RegionHints hints = RegionHints.inMemory();

        String url = gateway(true, hints).presignGet("photos", "a.jpg", 5, null, null);

        assertThat(url).contains("%2Feu-cz-1%2Fs3%2F");
        assertThat(provider.requests).extracting(Seen::query).containsExactly("[location]", "[list-type, max-keys]");
        assertThat(hints.regionFor("photos")).contains("eu-cz-1");
    }

    /**
     * Ceph answers a zonegroup name, R2 a location hint: a candidate the bucket refuses is not
     * learned, and neither is the guess the probe was accepted under, which proves nothing.
     */
    @Test
    void anAnswerThatIsNoSigningRegionIsNotLearned() {
        provider.locationAnswer = "default";
        provider.silentRefusals = true;
        List<String> stored = new ArrayList<>();
        RegionHints hints = new RegionHints(null, Map.of(), (bucket, region) -> stored.add(bucket + "=" + region));

        String url = gateway(true, hints).presignGet("photos", "a.jpg", 5, null, null);

        assertThat(url).contains("%2Fus-east-1%2Fs3%2F");
        assertThat(provider.signedRegions()).containsExactly("us-east-1", "default");
        assertThat(stored).isEmpty();
    }

    /**
     * A scoped key may not list the bucket root: denied past the signature check, the answer it
     * confirms is still the bucket's region.
     */
    @Test
    void anAnswerConfirmedByADeniedListingIsLearned() {
        provider.bucketRegions.put("photos", "eu-cz-1");
        provider.locationInAnyRegion = true;
        provider.rootListingDenied = true;
        RegionHints hints = RegionHints.inMemory();

        String url = gateway(true, hints).presignGet("photos", "a.jpg", 5, null, null);

        assertThat(url).contains("%2Feu-cz-1%2Fs3%2F");
        assertThat(hints.regionFor("photos")).contains("eu-cz-1");
    }

    /** No answer is AWS's us-east-1: when that is the guess, nothing more is asked. */
    @Test
    void anAnswerThatAgreesWithTheGuessCostsNothingMore() {
        provider.locationAnswer = "";
        RegionHints hints = RegionHints.inMemory();

        gateway(true, hints).presignGet("photos", "a.jpg", 5, null, null);

        assertThat(provider.requests).hasSize(1);
        assertThat(hints.regionFor("photos")).contains("us-east-1");
    }

    /** A copy is written to its destination, so that is the bucket whose region it is signed for. */
    @Test
    void aCopyIsSignedForItsDestinationBucketsRegion() {
        provider.bucketRegions.put("archive", "eu-cz-1");
        RegionHints hints = RegionHints.inMemory();

        gateway(true, hints).copyObject("photos", "a.jpg", "archive", "a.jpg");

        assertThat(provider.signedRegions()).containsExactly("us-east-1", "eu-cz-1");
        assertThat(hints.regionFor("archive")).contains("eu-cz-1");
    }

    /** An AWS endpoint names its own region: it is reported, never overridden. */
    @Test
    void aRegionTheConnectionChoseIsReportedWithTheOneTheProviderWants() {
        provider.bucketRegions.put("photos", "eu-cz-1");
        RegionHints hints = RegionHints.inMemory();

        assertThatThrownBy(() -> gateway(false, hints).listPage("photos", "", "/", 1000, null))
                .isInstanceOfSatisfying(
                        StorageException.class,
                        e -> assertThat(e.getRegionMismatch()).isEqualTo(new RegionMismatch("us-east-1", "eu-cz-1")));
        assertThat(provider.requests).hasSize(1);
        assertThat(hints.knows("photos")).isFalse();
    }

    /**
     * The corrected region refused too, expecting itself, is the provider's own fault: reported as
     * it answered, not as a region the user could fix, and not retried again.
     */
    @Test
    void aRefusalOfTheCorrectedRegionTooIsReportedNotRetriedAgain() {
        provider.bucketRegions.put("photos", "eu-cz-1");
        provider.refuseEverything = true;

        assertThatThrownBy(() -> gateway(true, RegionHints.inMemory()).listPage("photos", "", "/", 1000, null))
                .isInstanceOfSatisfying(
                        StorageException.class,
                        e -> assertThat(e.getRegionMismatch()).isNull());
        assertThat(provider.requests).hasSize(2);
    }

    @Test
    void everyRequestIsSignedForTheChosenRegion() {
        provider.serviceRegion = "eu-cz-1";
        provider.bucketRegions.put("photos", "eu-cz-1");

        V2StorageGateway gateway = chosen("eu-cz-1");
        gateway.listBuckets();
        gateway.listPage("photos", "", "/", 1000, null);

        assertThat(provider.signedRegions()).containsExactly("eu-cz-1", "eu-cz-1");
    }

    /** The user chose it, so the provider's refusal is theirs to read, not the backend's to override. */
    @Test
    void aChosenRegionTheProviderRefusesIsReportedAndNeverCorrected() {
        provider.bucketRegions.put("photos", "eu-cz-1");
        V2StorageGateway gateway = chosen("eu-de-2");

        for (int attempt = 0; attempt < 2; attempt++) {
            assertThatThrownBy(() -> gateway.listPage("photos", "", "/", 1000, null))
                    .isInstanceOfSatisfying(
                            StorageException.class,
                            e -> assertThat(e.getRegionMismatch()).isEqualTo(new RegionMismatch("eu-de-2", "eu-cz-1")));
        }
        assertThat(provider.signedRegions()).containsExactly("eu-de-2", "eu-de-2");
    }

    @Test
    void aPresignedLinkIsSignedForTheChosenRegionWithoutAskingTheProvider() {
        String url = chosen("eu-cz-1").presignGet("photos", "a.jpg", 5, null, null);

        assertThat(url).contains("%2Feu-cz-1%2Fs3%2F");
        assertThat(provider.requests).isEmpty();
    }

    @Test
    void aStreamedUploadIsSentOnceSignedForTheChosenRegionWithNoProbe() {
        provider.bucketRegions.put("photos", "eu-cz-1");
        byte[] body = "hello".getBytes(StandardCharsets.UTF_8);

        chosen("eu-cz-1")
                .putObject(
                        "photos",
                        "a.txt",
                        new ByteArrayInputStream(body),
                        ObjectAttributes.ofContentType("text/plain"),
                        body.length);

        assertThat(provider.requests).extracting(Seen::method).containsExactly("PUT");
        assertThat(provider.signedRegions()).containsExactly("eu-cz-1");
    }

    /** As {@code S3ClientProvider} leases a custom endpoint whose connection chose its region. */
    private V2StorageGateway chosen(String region) {
        ClientLeaser leaser = () -> RegionCorrectingS3Client.signingFor(
                new LeasedClient() {
                    @Override
                    public S3Client client() {
                        return s3;
                    }

                    @Override
                    public Function<String, S3Presigner> presigners() {
                        return bucket -> presigner(Region.US_EAST_1);
                    }

                    @Override
                    public int maxPresignMinutes() {
                        return Integer.MAX_VALUE;
                    }

                    @Override
                    public void close() {}
                },
                "us-east-1",
                region,
                r -> presigner(Region.of(r)));
        return new V2StorageGateway(leaser, null);
    }

    /** As {@code S3ClientProvider} leases: a custom endpoint's client corrects its region, any other is left alone. */
    private V2StorageGateway gateway(boolean regionIsGuess, RegionHints hints) {
        S3Presigner defaultPresigner = presigner(Region.US_EAST_1);
        ClientLeaser leaser = () -> {
            LeasedClient live = new LeasedClient() {
                @Override
                public S3Client client() {
                    return s3;
                }

                @Override
                public Function<String, S3Presigner> presigners() {
                    return bucket -> defaultPresigner;
                }

                @Override
                public int maxPresignMinutes() {
                    return Integer.MAX_VALUE;
                }

                @Override
                public void close() {}
            };
            return regionIsGuess
                    ? RegionCorrectingS3Client.correcting(
                            live, "us-east-1", region -> presigner(Region.of(region)), hints)
                    : live;
        };
        return new V2StorageGateway(leaser, null);
    }

    private S3Presigner presigner(Region region) {
        S3Presigner presigner = S3Presigner.builder()
                .region(region)
                .endpointOverride(ENDPOINT)
                .credentialsProvider(credentials())
                .serviceConfiguration(
                        S3Configuration.builder().pathStyleAccessEnabled(true).build())
                .build();
        presigners.add(presigner);
        return presigner;
    }

    private static StaticCredentialsProvider credentials() {
        return StaticCredentialsProvider.create(AwsBasicCredentials.create("AK", "SK"));
    }

    record Seen(String method, String path, String query, String signedRegion) {}

    /** An S3-compatible provider that checks the signing region the way eu-cz-1 does, and nothing else. */
    static final class Provider implements SdkHttpClient {

        final List<Seen> requests = new ArrayList<>();
        final Map<String, String> bucketRegions = new HashMap<>();
        String serviceRegion = "us-east-1";
        boolean refuseEverything;
        boolean locationNotImplemented;
        /** As on AWS: GetBucketLocation is accepted whatever region it is signed for. */
        boolean locationInAnyRegion;
        /** What GetBucketLocation answers instead of the bucket's region, as Ceph or R2 can. */
        String locationAnswer;
        /** Refuses a wrong region without naming the right one, as Oracle and Synology C2 do. */
        boolean silentRefusals;
        /** A key that may list only a prefix: listing the bucket root is denied, whatever the region. */
        boolean rootListingDenied;

        List<String> signedRegions() {
            return requests.stream().map(Seen::signedRegion).toList();
        }

        @Override
        public ExecutableHttpRequest prepareRequest(HttpExecuteRequest execute) {
            SdkHttpRequest request = execute.httpRequest();
            Matcher scope =
                    SCOPE.matcher(request.firstMatchingHeader("Authorization").orElse(""));
            String signed = scope.find() ? scope.group(1) : null;
            String path = request.encodedPath();
            String query = request.rawQueryParameters().keySet().toString();
            requests.add(new Seen(request.method().name(), path, query, signed));
            String bucket = path.replaceFirst("^/", "").split("/", 2)[0];
            String wanted = bucket.isEmpty() ? serviceRegion : bucketRegions.getOrDefault(bucket, "us-east-1");
            boolean location = query.contains("location");
            if (!(location && locationInAnyRegion) && silentRefusals && !wanted.equals(signed)) {
                return answer(
                        403,
                        "<Error><Code>SignatureDoesNotMatch</Code><Message>The request signature we calculated"
                                + " does not match the signature you provided.</Message></Error>");
            }
            if (rootListingDenied && query.contains("max-keys") && wanted.equals(signed)) {
                return answer(403, "<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>");
            }
            if (refuseEverything || !(location && locationInAnyRegion) && !wanted.equals(signed)) {
                return answer(401, """
                        <Error><Code>AccessDenied</Code><Message>the authorization header is malformed; \
                        the region '%s' is wrong; expecting '%s'</Message></Error>""".formatted(signed, wanted));
            }
            if (bucket.isEmpty()) {
                return answer(
                        200,
                        "<ListAllMyBucketsResult><Buckets><Bucket><Name>photos</Name></Bucket>"
                                + "</Buckets></ListAllMyBucketsResult>");
            }
            if (query.contains("location") && locationNotImplemented) {
                return answer(501, "<Error><Code>NotImplemented</Code><Message>Not implemented</Message></Error>");
            }
            if (location) {
                return answer(
                        200,
                        "<LocationConstraint>%s</LocationConstraint>"
                                .formatted(locationAnswer != null ? locationAnswer : wanted));
            }
            if (request.firstMatchingHeader("x-amz-copy-source").isPresent()) {
                return answer(
                        200,
                        "<CopyObjectResult><LastModified>2026-10-27T00:00:00.000Z</LastModified>"
                                + "<ETag>\"etag\"</ETag></CopyObjectResult>");
            }
            if (request.method().name().equals("PUT")) {
                return answer(200, "");
            }
            return answer(
                    200,
                    "<ListBucketResult><Name>%s</Name><KeyCount>0</KeyCount></ListBucketResult>".formatted(bucket));
        }

        private static ExecutableHttpRequest answer(int status, String body) {
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            return new ExecutableHttpRequest() {
                @Override
                public HttpExecuteResponse call() {
                    return HttpExecuteResponse.builder()
                            .response(SdkHttpResponse.builder()
                                    .statusCode(status)
                                    .putHeader("ETag", "\"etag\"")
                                    .build())
                            .responseBody(AbortableInputStream.create(new ByteArrayInputStream(bytes)))
                            .build();
                }

                @Override
                public void abort() {}
            };
        }

        @Override
        public void close() {}
    }
}
