package com.streamvessel.be.service.storage;

import java.util.Optional;
import java.util.function.Function;
import software.amazon.awssdk.core.SdkPlugin;
import software.amazon.awssdk.core.exception.SdkClientException;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.DelegatingS3Client;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.S3ServiceClientConfiguration;
import software.amazon.awssdk.services.s3.model.GetBucketLocationRequest;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Request;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.model.S3Exception;
import software.amazon.awssdk.services.s3.model.S3Request;
import software.amazon.awssdk.services.s3.model.UploadPartRequest;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

/**
 * An {@link S3Client} for a custom endpoint that signs each request for the region the connection
 * chose, or else for the one its bucket was learned to need, correcting a refusal that names
 * another. See "Signing regions on a custom endpoint" in docs/design-notes/secrets-and-storage.md.
 */
public final class RegionCorrectingS3Client extends DelegatingS3Client {

    private final S3Client s3;
    private final RegionHints hints;
    private final String ownRegion;
    private final String chosenRegion;

    RegionCorrectingS3Client(S3Client s3, String ownRegion, RegionHints hints) {
        this(s3, ownRegion, hints, null);
    }

    private RegionCorrectingS3Client(S3Client s3, String ownRegion, RegionHints hints, String chosenRegion) {
        super(s3);
        this.s3 = s3;
        this.ownRegion = ownRegion;
        this.hints = hints;
        this.chosenRegion = chosenRegion;
    }

    /**
     * {@code live}, its client correcting its own signing region and its presigners signing for
     * each bucket's: how a lease on a custom endpoint, whose region is only a guess, is handed out.
     *
     * @param ownRegion the region {@code live}'s client signs for
     * @param presignerIn a presigner for the same endpoint in a given region
     */
    public static LeasedClient correcting(
            LeasedClient live, String ownRegion, Function<String, S3Presigner> presignerIn, RegionHints hints) {
        return leased(live, new RegionCorrectingS3Client(live.client(), ownRegion, hints), presignerIn);
    }

    /**
     * {@code live}, signing every request for {@code chosenRegion} and never correcting it.
     *
     * @param ownRegion the region {@code live}'s client signs for
     * @param presignerIn a presigner for the same endpoint in a given region
     */
    public static LeasedClient signingFor(
            LeasedClient live, String ownRegion, String chosenRegion, Function<String, S3Presigner> presignerIn) {
        return leased(
                live,
                new RegionCorrectingS3Client(live.client(), ownRegion, RegionHints.inMemory(), chosenRegion),
                presignerIn);
    }

    private static LeasedClient leased(
            LeasedClient live, RegionCorrectingS3Client client, Function<String, S3Presigner> presignerIn) {
        return new LeasedClient() {
            @Override
            public S3Client client() {
                return client;
            }

            @Override
            public Function<String, S3Presigner> presigners() {
                return bucket -> presignerIn.apply(client.regionToPresignFor(bucket));
            }

            @Override
            public int maxPresignMinutes() {
                return live.maxPresignMinutes();
            }

            @Override
            public void close() {
                live.close();
            }
        };
    }

    @Override
    protected <T extends S3Request, R> R invokeOperation(T request, Function<T, R> operation) {
        if (chosenRegion != null) {
            return operation.apply(signedFor(request, chosenRegion));
        }
        String bucket = bucketOf(request);
        boolean replayable = !(request instanceof PutObjectRequest || request instanceof UploadPartRequest);
        if (!replayable) {
            findRegion(bucket);
        }
        String tried = regionFor(bucket);
        try {
            return operation.apply(signedFor(request, tried));
        } catch (S3Exception refused) {
            Optional<String> expected = WrongRegion.expectedRegion(refused).filter(region -> !region.equals(tried));
            if (expected.isEmpty()) {
                throw refused;
            }
            hints.learned(bucket, expected.get());
            if (!replayable) {
                // Its body is spent: reported, but the next attempt is signed right.
                throw refused;
            }
            return operation.apply(signedFor(request, expected.get()));
        }
    }

    /**
     * The region a presigned URL for {@code bucket} must be signed for. A URL fails in the
     * browser, not here, so the region is found out first when the bucket has no hint of its own.
     */
    String regionToPresignFor(String bucket) {
        if (chosenRegion != null) {
            return chosenRegion;
        }
        findRegion(bucket);
        return regionFor(bucket);
    }

    /**
     * Asks {@code GetBucketLocation}, and learns what it answers only once a bucket-level call has
     * accepted it; see "Signing regions on a custom endpoint" in the design notes for why its
     * answer, and its being accepted, are each only a candidate.
     */
    private void findRegion(String bucket) {
        if (bucket == null || hints.knows(bucket)) {
            return;
        }
        String tried = regionFor(bucket);
        String answer;
        try {
            answer = s3.getBucketLocation(signedFor(
                            GetBucketLocationRequest.builder().bucket(bucket).build(), tried))
                    .locationConstraintAsString();
        } catch (S3Exception refused) {
            WrongRegion.expectedRegion(refused)
                    .ifPresentOrElse(expected -> hints.learned(bucket, expected), () -> hints.assumed(bucket, tried));
            return;
        } catch (SdkClientException unreachable) {
            hints.assumed(bucket, tried);
            return;
        }
        Optional<String> stated = statedRegion(answer);
        if (stated.filter(tried::equals).isPresent()) {
            hints.learned(bucket, tried);
            return;
        }
        // An answer that is no region, or one no bucket call confirms, leaves only the guess,
        // which this call proves nothing about: kept for this gateway, never stored.
        stated.flatMap(candidate -> confirmed(bucket, candidate))
                .ifPresentOrElse(region -> hints.learned(bucket, region), () -> hints.assumed(bucket, tried));
    }

    /**
     * {@code candidate} if a bucket-level call signed for it gets past the signature check, or the
     * region its refusal names. An {@code AccessDenied} that names no region got past it: the key
     * may list only a prefix (a scoped connection, a share), and no provider refuses a wrong
     * signing region that way; they name the region, or answer {@code SignatureDoesNotMatch}.
     */
    private Optional<String> confirmed(String bucket, String candidate) {
        try {
            s3.listObjectsV2(signedFor(
                    ListObjectsV2Request.builder().bucket(bucket).maxKeys(0).build(), candidate));
            return Optional.of(candidate);
        } catch (S3Exception refused) {
            return WrongRegion.expectedRegion(refused).or(() -> deniedPastTheSignature(refused, candidate));
        } catch (SdkClientException unreachable) {
            return Optional.empty();
        }
    }

    private static Optional<String> deniedPastTheSignature(S3Exception refused, String candidate) {
        boolean denied = refused.awsErrorDetails() != null
                && "AccessDenied".equals(refused.awsErrorDetails().errorCode());
        return denied ? Optional.of(candidate) : Optional.empty();
    }

    /** A {@code LocationConstraint} as a region: AWS answers none for us-east-1, and its legacy {@code US} and {@code EU}. */
    public static Optional<String> statedRegion(String location) {
        if (location == null || location.isEmpty() || location.equals("US")) {
            return Optional.of("us-east-1");
        }
        if (location.equals("EU")) {
            return Optional.of("eu-west-1");
        }
        return PlainRegion.of(location);
    }

    private String regionFor(String bucket) {
        return hints.regionFor(bucket).orElse(ownRegion);
    }

    /** The bucket a request is about: its own, or for a copy the destination it is written to. */
    private static String bucketOf(S3Request request) {
        return request.getValueForField("Bucket", String.class)
                .or(() -> request.getValueForField("DestinationBucket", String.class))
                .orElse(null);
    }

    private <T extends S3Request> T signedFor(T request, String region) {
        if (region.equals(ownRegion)) {
            return request;
        }
        SdkPlugin plugin = config -> ((S3ServiceClientConfiguration.Builder) config).region(Region.of(region));
        return RequestOverrides.withOverride(request, override -> override.addPlugin(plugin));
    }
}
