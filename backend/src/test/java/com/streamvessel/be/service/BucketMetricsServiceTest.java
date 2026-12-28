package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.advice.StorageExceptionAdvice;
import com.streamvessel.be.controller.dto.BucketMetricsDto;
import com.streamvessel.be.controller.dto.error.ErrorResponse;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.S3ClientProvider.ClientTimeouts;
import com.streamvessel.be.service.storage.StorageException;
import java.net.UnknownHostException;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockHttpServletRequest;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.awscore.exception.AwsErrorDetails;
import software.amazon.awssdk.core.exception.ApiCallTimeoutException;
import software.amazon.awssdk.core.exception.SdkClientException;
import software.amazon.awssdk.core.exception.SdkException;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.cloudwatch.CloudWatchClient;
import software.amazon.awssdk.services.cloudwatch.model.CloudWatchException;
import software.amazon.awssdk.services.cloudwatch.model.GetMetricDataRequest;
import software.amazon.awssdk.services.cloudwatch.model.GetMetricDataResponse;
import software.amazon.awssdk.services.cloudwatch.model.MetricDataQuery;
import software.amazon.awssdk.services.cloudwatch.model.MetricDataResult;

/**
 * {@link BucketMetricsService#read} against a mocked {@link CloudWatchClient} — this project
 * carries no WireMock or MockWebServer ({@code build.gradle}), and the client is built per call
 * (never cached), so the test seam is a {@link BucketMetricsService.CloudWatchClientFactory}
 * handed a package-private constructor, mirroring {@code BucketExposureServiceTest}'s fake
 * collaborator.
 */
@ExtendWith(MockitoExtension.class)
class BucketMetricsServiceTest {

    private static final String BUCKET = "my-bucket";
    private static final Instant NOW = Instant.parse("2026-09-27T12:00:00Z");
    private static final Region REGION = Region.US_WEST_2;
    private static final S3ClientProvider.ConnectionCredentials KEY_PAIR =
            S3ClientProvider.ConnectionCredentials.of(AwsBasicCredentials.create("AKIAEXAMPLE", "secret"));

    @Mock
    private S3ClientProvider clientProvider;

    private S3ConnectionEntity connection;
    private Clock clock;

    @BeforeEach
    void setUp() {
        connection = new S3ConnectionEntity();
        connection.setAccessKey("AKIAEXAMPLE");
        connection.setServiceEndpoint("");
        clock = Clock.fixed(NOW, ZoneOffset.UTC);
    }

    private BucketMetricsService serviceBuilding(CloudWatchClient client) {
        return new BucketMetricsService(clientProvider, clock, (credentials, region) -> client);
    }

    private BucketMetricsService serviceThatMustNotBuildAClient() {
        return new BucketMetricsService(clientProvider, clock, (credentials, region) -> {
            throw new AssertionError("must not build a CloudWatch client on this path");
        });
    }

    @Test
    void refusesANonAwsConnectionWithoutBuildingAClient() {
        when(clientProvider.isAwsConnection(connection)).thenReturn(false);
        BucketMetricsService service = serviceThatMustNotBuildAClient();

        assertThatThrownBy(() -> service.read(connection, BUCKET))
                .isInstanceOf(BucketMetricsException.class)
                .satisfies(e ->
                        assertThat(((BucketMetricsException) e).getStatusCode()).isEqualTo(HttpStatus.NOT_IMPLEMENTED));
        verify(clientProvider, never()).credentialsFor(any());
    }

    @Test
    void refusesAnAwsConnectionWhoseRegionCannotBeConfirmed() {
        when(clientProvider.isAwsConnection(connection)).thenReturn(true);
        when(clientProvider.probeRegion(connection, BUCKET)).thenReturn(Optional.empty());
        BucketMetricsService service = serviceThatMustNotBuildAClient();

        assertThatThrownBy(() -> service.read(connection, BUCKET))
                .isInstanceOf(BucketMetricsException.class)
                .satisfies(e -> {
                    assertThat(((BucketMetricsException) e).getStatusCode()).isEqualTo(HttpStatus.NOT_IMPLEMENTED);
                    assertThat(((BucketMetricsException) e).getMessage()).contains("region");
                });
        verify(clientProvider, never()).credentialsFor(any());
    }

    @Test
    void queriesEveryStorageTypePlusOneObjectCountQueryOverTheLastSevenDays() {
        when(clientProvider.isAwsConnection(connection)).thenReturn(true);
        when(clientProvider.probeRegion(connection, BUCKET)).thenReturn(Optional.of(REGION));
        when(clientProvider.credentialsFor(connection)).thenReturn(KEY_PAIR);
        CloudWatchClient cloudWatch = mock(CloudWatchClient.class);
        when(cloudWatch.getMetricData(any(GetMetricDataRequest.class)))
                .thenReturn(GetMetricDataResponse.builder()
                        .metricDataResults(List.of())
                        .build());
        BucketMetricsService service = serviceBuilding(cloudWatch);

        // An empty response is also the 409 case; this test only cares about the request shape.
        assertThatThrownBy(() -> service.read(connection, BUCKET)).isInstanceOf(BucketMetricsException.class);

        ArgumentCaptor<GetMetricDataRequest> captor = ArgumentCaptor.forClass(GetMetricDataRequest.class);
        verify(cloudWatch).getMetricData(captor.capture());
        GetMetricDataRequest request = captor.getValue();

        assertThat(request.startTime()).isEqualTo(NOW.minus(7, ChronoUnit.DAYS));
        assertThat(request.endTime()).isEqualTo(NOW);
        assertThat(request.metricDataQueries()).hasSize(BucketMetricsService.STORAGE_TYPES.size() + 1);

        List<MetricDataQuery> byteQueries = request.metricDataQueries().stream()
                .filter(q -> "BucketSizeBytes".equals(q.metricStat().metric().metricName()))
                .toList();
        assertThat(byteQueries).hasSize(BucketMetricsService.STORAGE_TYPES.size());
        Set<String> queriedStorageTypes =
                byteQueries.stream().map(q -> dimension(q, "StorageType")).collect(Collectors.toSet());
        assertThat(queriedStorageTypes).isEqualTo(Set.copyOf(BucketMetricsService.STORAGE_TYPES));
        byteQueries.forEach(q -> {
            assertThat(q.metricStat().metric().namespace()).isEqualTo("AWS/S3");
            assertThat(q.metricStat().period()).isEqualTo(86400);
            assertThat(q.metricStat().stat()).isEqualTo("Average");
            assertThat(dimension(q, "BucketName")).isEqualTo(BUCKET);
        });

        List<MetricDataQuery> objectQueries = request.metricDataQueries().stream()
                .filter(q -> "NumberOfObjects".equals(q.metricStat().metric().metricName()))
                .toList();
        assertThat(objectQueries).hasSize(1);
        assertThat(dimension(objectQueries.get(0), "StorageType")).isEqualTo("AllStorageTypes");
        assertThat(dimension(objectQueries.get(0), "BucketName")).isEqualTo(BUCKET);
    }

    @Test
    void sumsWhicheverByteQueriesAnsweredAndTakesTheNewestDatapointPerQuery() {
        when(clientProvider.isAwsConnection(connection)).thenReturn(true);
        when(clientProvider.probeRegion(connection, BUCKET)).thenReturn(Optional.of(REGION));
        when(clientProvider.credentialsFor(connection)).thenReturn(KEY_PAIR);

        MetricDataResult standard = result(
                "bytesStandardStorage",
                List.of(NOW.minus(2, ChronoUnit.DAYS), NOW.minus(1, ChronoUnit.DAYS)),
                List.of(100.0, 150.0));
        MetricDataResult glacier = result("bytesGlacierStorage", List.of(NOW.minus(1, ChronoUnit.DAYS)), List.of(50.0));
        MetricDataResult empty = result("bytesOneZoneIAStorage", List.of(), List.of());
        MetricDataResult objects = result(
                "objectsAllStorageTypes",
                List.of(NOW.minus(3, ChronoUnit.DAYS), NOW.minus(1, ChronoUnit.DAYS)),
                List.of(9.0, 12.0));
        CloudWatchClient cloudWatch = mock(CloudWatchClient.class);
        when(cloudWatch.getMetricData(any(GetMetricDataRequest.class)))
                .thenReturn(GetMetricDataResponse.builder()
                        .metricDataResults(standard, glacier, empty, objects)
                        .build());
        BucketMetricsService service = serviceBuilding(cloudWatch);

        BucketMetricsDto dto = service.read(connection, BUCKET);

        assertThat(dto.bucket()).isEqualTo(BUCKET);
        // Newest of standard (150 @ -1d) + newest of glacier (50 @ -1d); the empty query contributes 0.
        assertThat(dto.bytes()).isEqualTo(200L);
        assertThat(dto.objects()).isEqualTo(12L);
        assertThat(dto.reportedAt()).isEqualTo(NOW.minus(1, ChronoUnit.DAYS).toString());
        verify(cloudWatch).close();
    }

    @Test
    void answersForbiddenWhenTheKeysCannotReadCloudWatch() {
        when(clientProvider.isAwsConnection(connection)).thenReturn(true);
        when(clientProvider.probeRegion(connection, BUCKET)).thenReturn(Optional.of(REGION));
        when(clientProvider.credentialsFor(connection)).thenReturn(KEY_PAIR);
        CloudWatchClient cloudWatch = mock(CloudWatchClient.class);
        when(cloudWatch.getMetricData(any(GetMetricDataRequest.class)))
                .thenThrow(CloudWatchException.builder()
                        .statusCode(403)
                        .awsErrorDetails(AwsErrorDetails.builder()
                                .errorCode("AccessDenied")
                                .errorMessage("User is not authorized")
                                .build())
                        .build());
        BucketMetricsService service = serviceBuilding(cloudWatch);

        assertThatThrownBy(() -> service.read(connection, BUCKET))
                .isInstanceOf(BucketMetricsException.class)
                .satisfies(e -> {
                    assertThat(((BucketMetricsException) e).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
                    assertThat(((BucketMetricsException) e).getMessage()).contains("CloudWatch");
                });
        verify(cloudWatch).close();
    }

    @Test
    void answersConflictNamingTheRegionWhenNothingCameBackAtAll() {
        when(clientProvider.isAwsConnection(connection)).thenReturn(true);
        when(clientProvider.probeRegion(connection, BUCKET)).thenReturn(Optional.of(REGION));
        when(clientProvider.credentialsFor(connection)).thenReturn(KEY_PAIR);
        List<MetricDataResult> allEmpty = BucketMetricsService.STORAGE_TYPES.stream()
                .map(type -> result("bytes" + type, List.of(), List.of()))
                .collect(Collectors.toCollection(java.util.ArrayList::new));
        allEmpty.add(result("objectsAllStorageTypes", List.of(), List.of()));
        CloudWatchClient cloudWatch = mock(CloudWatchClient.class);
        when(cloudWatch.getMetricData(any(GetMetricDataRequest.class)))
                .thenReturn(GetMetricDataResponse.builder()
                        .metricDataResults(allEmpty)
                        .build());
        BucketMetricsService service = serviceBuilding(cloudWatch);

        assertThatThrownBy(() -> service.read(connection, BUCKET))
                .isInstanceOf(BucketMetricsException.class)
                .satisfies(e -> {
                    assertThat(((BucketMetricsException) e).getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
                    assertThat(((BucketMetricsException) e).getMessage())
                            .isEqualTo("CloudWatch has no figure for this bucket in us-west-2.");
                });
        verify(cloudWatch).close();
    }

    /**
     * Half a reading is not a reading. Bytes with no object count would render "4.9 TB - 0 objects"
     * and a count with no bytes "0 B - 1,480,915 objects"; both are plain untruths, so a response
     * carrying one half is refused exactly as an empty one is.
     */
    @Test
    void answersConflictWhenTheObjectCountIsMissingEvenThoughBytesCameBack() {
        when(clientProvider.isAwsConnection(connection)).thenReturn(true);
        when(clientProvider.probeRegion(connection, BUCKET)).thenReturn(Optional.of(REGION));
        when(clientProvider.credentialsFor(connection)).thenReturn(KEY_PAIR);
        CloudWatchClient cloudWatch = mock(CloudWatchClient.class);
        when(cloudWatch.getMetricData(any(GetMetricDataRequest.class)))
                .thenReturn(GetMetricDataResponse.builder()
                        .metricDataResults(
                                result(
                                        "bytesStandardStorage",
                                        List.of(Instant.parse("2026-09-26T00:00:00Z")),
                                        List.of(1024.0)),
                                result("objectsAllStorageTypes", List.of(), List.of()))
                        .build());
        BucketMetricsService service = serviceBuilding(cloudWatch);

        assertThatThrownBy(() -> service.read(connection, BUCKET))
                .isInstanceOf(BucketMetricsException.class)
                .satisfies(e ->
                        assertThat(((BucketMetricsException) e).getStatusCode()).isEqualTo(HttpStatus.CONFLICT));
        verify(cloudWatch).close();
    }

    /** The mirror of the case above: a count with no bytes behind it is refused too. */
    @Test
    void answersConflictWhenNoByteQueryAnsweredEvenThoughTheCountDid() {
        when(clientProvider.isAwsConnection(connection)).thenReturn(true);
        when(clientProvider.probeRegion(connection, BUCKET)).thenReturn(Optional.of(REGION));
        when(clientProvider.credentialsFor(connection)).thenReturn(KEY_PAIR);
        CloudWatchClient cloudWatch = mock(CloudWatchClient.class);
        when(cloudWatch.getMetricData(any(GetMetricDataRequest.class)))
                .thenReturn(GetMetricDataResponse.builder()
                        .metricDataResults(
                                result("bytesStandardStorage", List.of(), List.of()),
                                result(
                                        "objectsAllStorageTypes",
                                        List.of(Instant.parse("2026-09-26T00:00:00Z")),
                                        List.of(7.0)))
                        .build());
        BucketMetricsService service = serviceBuilding(cloudWatch);

        assertThatThrownBy(() -> service.read(connection, BUCKET))
                .isInstanceOf(BucketMetricsException.class)
                .satisfies(e ->
                        assertThat(((BucketMetricsException) e).getStatusCode()).isEqualTo(HttpStatus.CONFLICT));
        verify(cloudWatch).close();
    }

    @Test
    void closesTheClientEvenWhenTheCallFailsWithSomethingOtherThanAccessDenied() {
        when(clientProvider.isAwsConnection(connection)).thenReturn(true);
        when(clientProvider.probeRegion(connection, BUCKET)).thenReturn(Optional.of(REGION));
        when(clientProvider.credentialsFor(connection)).thenReturn(KEY_PAIR);
        CloudWatchClient cloudWatch = mock(CloudWatchClient.class);
        when(cloudWatch.getMetricData(any(GetMetricDataRequest.class)))
                .thenThrow(CloudWatchException.builder().statusCode(500).build());
        BucketMetricsService service = serviceBuilding(cloudWatch);

        assertThatThrownBy(() -> service.read(connection, BUCKET)).isInstanceOf(StorageException.class);
        verify(cloudWatch).close();
    }

    /** The status the web app sees, through the advice that maps every other provider failure. */
    @Test
    void otherRefusalsGetTheStatusOfAnyProviderFailure() {
        assertThat(answerTo(refusal(400, "Throttling")).getHttpStatus()).isEqualTo(429);
        assertThat(answerTo(refusal(429, "TooManyRequests")).getHttpStatus()).isEqualTo(429);
        assertThat(answerTo(refusal(400, "InvalidParameterValue")).getHttpStatus())
                .isEqualTo(422);
        assertThat(answerTo(refusal(503, "ServiceUnavailable")).getHttpStatus()).isEqualTo(502);

        ErrorResponse refused = answerTo(refusal(400, "InvalidParameterValue"));
        assertThat(refused.getProvider().status()).isEqualTo(400);
        assertThat(refused.getProvider().message()).isEqualTo("CloudWatch's own words");
    }

    @Test
    void noAnswerIsABadGatewayThatSaysWhy() {
        ErrorResponse timedOut = answerTo(ApiCallTimeoutException.create(60_000));
        assertThat(timedOut.getHttpStatus()).isEqualTo(502);
        assertThat(timedOut.getFieldErrors().getFirst().getErrorCode()).isEqualTo("StorageUnreachable");

        ErrorResponse unknownHost =
                answerTo(SdkClientException.create("no address", new UnknownHostException("monitoring")));
        assertThat(unknownHost.getHttpStatus()).isEqualTo(502);
        assertThat(unknownHost.getFieldErrors().getFirst().getErrorCode()).isEqualTo("UnknownHost");
    }

    @Test
    void theRealClientGivesUpOnACallThatStalls() {
        try (CloudWatchClient client = BucketMetricsService.buildClient(
                StaticCredentialsProvider.create(AwsBasicCredentials.create("AKIAEXAMPLE", "secret")), REGION)) {
            var limits = client.serviceClientConfiguration().overrideConfiguration();
            assertThat(limits.apiCallTimeout()).contains(ClientTimeouts.API.apiCallTimeout());
            assertThat(limits.apiCallAttemptTimeout()).contains(ClientTimeouts.API.apiCallAttemptTimeout());
        }
    }

    private static CloudWatchException refusal(int status, String code) {
        return (CloudWatchException) CloudWatchException.builder()
                .statusCode(status)
                .awsErrorDetails(AwsErrorDetails.builder()
                        .errorCode(code)
                        .errorMessage("CloudWatch's own words")
                        .build())
                .build();
    }

    private ErrorResponse answerTo(SdkException failure) {
        when(clientProvider.isAwsConnection(connection)).thenReturn(true);
        when(clientProvider.probeRegion(connection, BUCKET)).thenReturn(Optional.of(REGION));
        when(clientProvider.credentialsFor(connection)).thenReturn(KEY_PAIR);
        CloudWatchClient cloudWatch = mock(CloudWatchClient.class);
        when(cloudWatch.getMetricData(any(GetMetricDataRequest.class))).thenThrow(failure);
        StorageException raised = catchThrowableOfType(
                StorageException.class, () -> serviceBuilding(cloudWatch).read(connection, BUCKET));
        return new StorageExceptionAdvice()
                .handle(raised, new MockHttpServletRequest("GET", "/api/s3/object/bucket/metrics"))
                .getBody();
    }

    @Test
    void closesTheClientOnSuccessToo() {
        when(clientProvider.isAwsConnection(connection)).thenReturn(true);
        when(clientProvider.probeRegion(connection, BUCKET)).thenReturn(Optional.of(REGION));
        when(clientProvider.credentialsFor(connection)).thenReturn(KEY_PAIR);
        CloudWatchClient cloudWatch = mock(CloudWatchClient.class);
        when(cloudWatch.getMetricData(any(GetMetricDataRequest.class)))
                .thenReturn(GetMetricDataResponse.builder()
                        .metricDataResults(
                                result("bytesStandardStorage", List.of(NOW), List.of(42.0)),
                                // Both halves, because a reading is only a success with both: this
                                // test is about the client being closed, not about what half an
                                // answer renders as.
                                result("objectsAllStorageTypes", List.of(NOW), List.of(7.0)))
                        .build());
        BucketMetricsService service = serviceBuilding(cloudWatch);

        BucketMetricsDto dto = service.read(connection, BUCKET);

        assertThat(dto.bytes()).isEqualTo(42L);
        assertThat(dto.objects()).isEqualTo(7L);
        verify(cloudWatch).close();
    }

    private static String dimension(MetricDataQuery query, String name) {
        return query.metricStat().metric().dimensions().stream()
                .filter(d -> name.equals(d.name()))
                .findFirst()
                .orElseThrow()
                .value();
    }

    private static MetricDataResult result(String id, List<Instant> timestamps, List<Double> values) {
        return MetricDataResult.builder()
                .id(id)
                .timestamps(timestamps)
                .values(values)
                .build();
    }
}
