package com.streamvessel.be.service;

import com.streamvessel.be.controller.dto.BucketMetricsDto;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.S3ClientProvider.ClientTimeouts;
import com.streamvessel.be.service.storage.AwsServiceFailures;
import com.streamvessel.be.service.storage.StorageException;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import software.amazon.awssdk.auth.credentials.AwsCredentialsProvider;
import software.amazon.awssdk.core.exception.SdkException;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.cloudwatch.CloudWatchClient;
import software.amazon.awssdk.services.cloudwatch.model.CloudWatchException;
import software.amazon.awssdk.services.cloudwatch.model.Dimension;
import software.amazon.awssdk.services.cloudwatch.model.GetMetricDataRequest;
import software.amazon.awssdk.services.cloudwatch.model.GetMetricDataResponse;
import software.amazon.awssdk.services.cloudwatch.model.Metric;
import software.amazon.awssdk.services.cloudwatch.model.MetricDataQuery;
import software.amazon.awssdk.services.cloudwatch.model.MetricDataResult;
import software.amazon.awssdk.services.cloudwatch.model.MetricStat;

/**
 * Amazon's own daily figure for a bucket, read from CloudWatch rather than counted — the cheap
 * half of the bucket-size feature, {@code S3Service.measureBucketChunk}'s bounded count being the
 * expensive one. AWS only ({@link S3ClientProvider#isAwsConnection}), and only once the bucket's
 * region has been confirmed on the wire ({@link S3ClientProvider#probeRegion}): a wrong region
 * and an unpublished bucket both answer with an empty datapoint list, and this class must never
 * guess a region to avoid conflating the two.
 *
 * <p>{@code BucketSizeBytes} is published per storage class and has no {@code AllStorageTypes}
 * value, so one {@link #read} issues a single {@code GetMetricData} call carrying a query per
 * entry in {@link #STORAGE_TYPES} plus one {@code NumberOfObjects}/{@code AllStorageTypes} query
 * — that dimension is the only valid one for that metric. Whichever byte queries come back with a
 * datapoint are summed; the object count is read directly, never summed. An all-empty response —
 * not one query missing a datapoint, every one of them — cannot be told apart from a wrong region
 * by the response alone, so it is reported by name rather than guessed at (see {@link #read}).
 *
 * <p>The client is built fresh per call, from the connection's own credentials, and closed on
 * every path in a try-with-resources: a metrics read happens once per press, so there is nothing
 * here worth the second lifecycle a cached client would be (contrast {@link S3ClientProvider}'s
 * own cache, which exists because its clients are leased many times over a connection's life).
 */
@Service
public class BucketMetricsService {

    private static final String NAMESPACE = "AWS/S3";
    private static final int PERIOD_SECONDS = 86400;
    private static final String STATISTIC = "Average";
    private static final long WINDOW_DAYS = 7;
    private static final String BUCKET_NAME_DIMENSION = "BucketName";
    private static final String STORAGE_TYPE_DIMENSION = "StorageType";
    private static final String ALL_STORAGE_TYPES = "AllStorageTypes";
    private static final String OBJECTS_QUERY_ID = "objectsAllStorageTypes";

    /**
     * Every {@code BucketSizeBytes} storage-type dimension value AWS currently publishes for S3.
     * Querying only {@code StandardStorage} would report a bucket fully transitioned to Glacier as
     * 0 bytes next to a correct object count, and any bucket with a lifecycle transition rule as a
     * fraction of what it is actually billed — so every one of these is queried, and whichever
     * come back with a datapoint are summed. The {@code *SizeOverhead}/{@code *ObjectOverhead}
     * entries are real, separately billed bytes (S3's per-object metadata and rounding overhead
     * for Standard-IA, One Zone-IA, and the two Glacier tiers), not duplicates of the storage
     * entries beside them.
     *
     * <p><b>This is the canonical list.</b> The frontend's {@code cloudwatch-metrics.ts} (the web app
     * Task 4) must hold the exact same values, in the exact same spelling — the two sides summing
     * a different set of storage types would silently report two different totals for the same
     * bucket. Add or remove a storage type on both lists together, never on just one.
     */
    static final List<String> STORAGE_TYPES = List.of(
            "StandardStorage",
            "IntelligentTieringFAStorage",
            "IntelligentTieringIAStorage",
            "IntelligentTieringAAStorage",
            "IntelligentTieringAIAStorage",
            "IntelligentTieringDAAStorage",
            "StandardIAStorage",
            "StandardIASizeOverhead",
            "StandardIAObjectOverhead",
            "OneZoneIAStorage",
            "OneZoneIASizeOverhead",
            "OneZoneIAObjectOverhead",
            "ReducedRedundancyStorage",
            "GlacierInstantRetrievalStorage",
            "GlacierStorage",
            "GlacierStagingStorage",
            "GlacierObjectOverhead",
            "GlacierS3ObjectOverhead",
            "DeepArchiveStorage",
            "DeepArchiveObjectOverhead",
            "DeepArchiveS3ObjectOverhead",
            "DeepArchiveStagingStorage",
            "ExpressOneZoneStorage");

    private final S3ClientProvider clientProvider;
    private final Clock clock;
    private final CloudWatchClientFactory clientFactory;

    @Autowired
    public BucketMetricsService(S3ClientProvider clientProvider, Clock clock) {
        this(clientProvider, clock, BucketMetricsService::buildClient);
    }

    /**
     * Test seam: a fake {@link CloudWatchClientFactory} in place of one that opens a real socket.
     * This project carries no WireMock or MockWebServer ({@code build.gradle}), so
     * {@code BucketMetricsServiceTest} hands back a Mockito mock {@link CloudWatchClient} instead.
     */
    BucketMetricsService(S3ClientProvider clientProvider, Clock clock, CloudWatchClientFactory clientFactory) {
        this.clientProvider = clientProvider;
        this.clock = clock;
        this.clientFactory = clientFactory;
    }

    /**
     * Amazon's own figure for {@code bucket}, as of the newest datapoint CloudWatch published for
     * it in the last {@value #WINDOW_DAYS} days. Never returns a floor or a ceiling the way a
     * partial count would — this is Amazon's own number, taken as reported.
     *
     * Three distinct refusals, each saying which it was: a non-AWS connection or one whose
     * region cannot be confirmed answers {@code 501} rather than querying a guessed region;
     * credentials CloudWatch itself refuses answer {@code 403}; and a response with no datapoint
     * anywhere in it — indistinguishable from a wrong region by shape alone, which is exactly why
     * the two guards above run first — answers {@code 409} naming the region that was queried. Any
     * other refusal, and no answer at all, is a {@link StorageException}, so it gets the status every
     * other provider failure does.
     */
    public BucketMetricsDto read(S3ConnectionEntity connection, String bucket) {
        if (!clientProvider.isAwsConnection(connection)) {
            throw notImplemented("CloudWatch bucket metrics are only available on an AWS connection.");
        }
        Region region = clientProvider
                .probeRegion(connection, bucket)
                .orElseThrow(() -> notImplemented("This bucket's AWS region could not be confirmed."));

        try (S3ClientProvider.ConnectionCredentials credentials = clientProvider.credentialsFor(connection);
                CloudWatchClient cloudWatch = clientFactory.build(credentials.provider(), region)) {
            GetMetricDataResponse response;
            try {
                response = cloudWatch.getMetricData(buildRequest(bucket, clock.instant()));
            } catch (SdkException e) {
                if (e instanceof CloudWatchException refusal && isAccessDenied(refusal)) {
                    throw new BucketMetricsException(
                            HttpStatus.FORBIDDEN, "These credentials cannot read CloudWatch for this bucket.");
                }
                throw AwsServiceFailures.toStorageException(e, code -> code);
            }
            return toDto(bucket, region, response);
        }
    }

    private static BucketMetricsException notImplemented(String message) {
        return new BucketMetricsException(HttpStatus.NOT_IMPLEMENTED, message);
    }

    private static boolean isAccessDenied(CloudWatchException e) {
        return e.statusCode() == 403
                || (e.awsErrorDetails() != null
                        && "AccessDenied".equals(e.awsErrorDetails().errorCode()));
    }

    static GetMetricDataRequest buildRequest(String bucket, Instant now) {
        List<MetricDataQuery> queries = new ArrayList<>(STORAGE_TYPES.size() + 1);
        for (String storageType : STORAGE_TYPES) {
            queries.add(sizeQuery(bucket, storageType));
        }
        queries.add(objectsQuery(bucket));
        return GetMetricDataRequest.builder()
                .startTime(now.minus(WINDOW_DAYS, ChronoUnit.DAYS))
                .endTime(now)
                .metricDataQueries(queries)
                .build();
    }

    private static MetricDataQuery sizeQuery(String bucket, String storageType) {
        return MetricDataQuery.builder()
                .id(byteQueryId(storageType))
                .metricStat(MetricStat.builder()
                        .metric(Metric.builder()
                                .namespace(NAMESPACE)
                                .metricName("BucketSizeBytes")
                                .dimensions(
                                        Dimension.builder()
                                                .name(BUCKET_NAME_DIMENSION)
                                                .value(bucket)
                                                .build(),
                                        Dimension.builder()
                                                .name(STORAGE_TYPE_DIMENSION)
                                                .value(storageType)
                                                .build())
                                .build())
                        .period(PERIOD_SECONDS)
                        .stat(STATISTIC)
                        .build())
                .build();
    }

    private static MetricDataQuery objectsQuery(String bucket) {
        return MetricDataQuery.builder()
                .id(OBJECTS_QUERY_ID)
                .metricStat(MetricStat.builder()
                        .metric(Metric.builder()
                                .namespace(NAMESPACE)
                                .metricName("NumberOfObjects")
                                .dimensions(
                                        Dimension.builder()
                                                .name(BUCKET_NAME_DIMENSION)
                                                .value(bucket)
                                                .build(),
                                        Dimension.builder()
                                                .name(STORAGE_TYPE_DIMENSION)
                                                .value(ALL_STORAGE_TYPES)
                                                .build())
                                .build())
                        .period(PERIOD_SECONDS)
                        .stat(STATISTIC)
                        .build())
                .build();
    }

    /** {@code "bytes" + storageType} — unique because {@link #STORAGE_TYPES} is, and starts with
     *  the lowercase letter {@code GetMetricData}'s {@code Id} pattern requires. */
    private static String byteQueryId(String storageType) {
        return "bytes" + storageType;
    }

    /**
     * Sums whichever byte queries answered and reads the object count directly, both by the
     * newest datapoint each query reported. A response carrying one half and not the other is
     * refused rather than half-reported - see the comment on that branch — never the first element, since nothing here relies
     * on the response preserving request order. {@code reportedAt} is the newest of the datapoints
     * actually used, not "now": these are daily metrics with a 24-48h delivery lag, and a caller
     * showing the figure needs to know how stale it is.
     */
    private BucketMetricsDto toDto(String bucket, Region region, GetMetricDataResponse response) {
        Map<String, MetricDataResult> byId =
                response.metricDataResults().stream().collect(Collectors.toMap(MetricDataResult::id, r -> r));

        long bytes = 0;
        Instant reportedAt = null;
        boolean anyBytes = false;
        for (String storageType : STORAGE_TYPES) {
            Optional<Datapoint> datapoint = newestDatapoint(byId.get(byteQueryId(storageType)));
            if (datapoint.isPresent()) {
                anyBytes = true;
                bytes += Math.round(datapoint.get().value());
                reportedAt = latest(reportedAt, datapoint.get().timestamp());
            }
        }
        Optional<Datapoint> objectsDatapoint = newestDatapoint(byId.get(OBJECTS_QUERY_ID));

        // Both halves or nothing. A reading missing one half is not a partial answer that a caller
        // can qualify on screen: bytes with no count renders "4.9 TB - 0 objects", and a count with
        // no bytes renders "0 B - 1,480,915 objects". Either is a plain untruth, and the honest
        // answer is the same one an empty response gets. AWS publishes both together, so this is an
        // anomaly rather than a case worth half-reporting.
        if (!anyBytes || objectsDatapoint.isEmpty()) {
            // Deliberately not "unpublished" or any other guess: this response is the same shape
            // a wrong region would produce, and the two guards in read() are what rule that out
            // before this method ever runs — so the message names what was queried, not a cause.
            throw new BucketMetricsException(
                    HttpStatus.CONFLICT, "CloudWatch has no figure for this bucket in %s.".formatted(region.id()));
        }
        reportedAt = latest(reportedAt, objectsDatapoint.get().timestamp());

        return new BucketMetricsDto(
                bucket, bytes, Math.round(objectsDatapoint.get().value()), reportedAt.toString());
    }

    private static Instant latest(Instant current, Instant candidate) {
        return current == null || candidate.isAfter(current) ? candidate : current;
    }

    /** One query's most recent datapoint, empty when it reported none. Not assumed to be
     *  {@code values().get(0)}: nothing here relies on {@code GetMetricData}'s response ordering. */
    private static Optional<Datapoint> newestDatapoint(MetricDataResult result) {
        if (result == null || result.values().isEmpty()) {
            return Optional.empty();
        }
        int newestIndex = 0;
        Instant newestTimestamp = result.timestamps().get(0);
        for (int i = 1; i < result.timestamps().size(); i++) {
            Instant candidate = result.timestamps().get(i);
            if (candidate.isAfter(newestTimestamp)) {
                newestTimestamp = candidate;
                newestIndex = i;
            }
        }
        return Optional.of(new Datapoint(result.values().get(newestIndex), newestTimestamp));
    }

    private record Datapoint(double value, Instant timestamp) {}

    static CloudWatchClient buildClient(AwsCredentialsProvider credentials, Region region) {
        return CloudWatchClient.builder()
                .credentialsProvider(credentials)
                .region(region)
                .overrideConfiguration(override -> override.apiCallTimeout(ClientTimeouts.API.apiCallTimeout())
                        .apiCallAttemptTimeout(ClientTimeouts.API.apiCallAttemptTimeout()))
                .build();
    }

    /** Test seam: builds the one {@link CloudWatchClient} a call needs, from that call's own
     *  credentials and confirmed region. */
    @FunctionalInterface
    interface CloudWatchClientFactory {
        CloudWatchClient build(AwsCredentialsProvider credentials, Region region);
    }
}
