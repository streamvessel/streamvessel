package com.streamvessel.be.service.account;

import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.settings.CreateBucketRequest;
import com.streamvessel.be.controller.dto.settings.CreatedBucketDto;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.BucketCreationException;
import com.streamvessel.be.service.ConnectionRegionHints;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.CorsOutcome;
import com.streamvessel.be.service.CorsService;
import com.streamvessel.be.service.CorsStatus;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.web.server.ResponseStatusException;

class S3ConnectionServiceCreateBucketTest {

    private static final long USER_ID = 7L;
    private static final UUID CONNECTION_ID = UUID.randomUUID();
    private static final String ORIGIN = HTTPS_APP_STREAMVESSEL_TEST;
    private static final String CUSTOM_ENDPOINT = "https://s3.storage.test";
    private static final String NAME = "new-bucket";

    private final S3ConnectionRepository repository = mock(S3ConnectionRepository.class);
    private final ConnectionSecrets connectionSecrets = mock(ConnectionSecrets.class);
    private final CorsService corsService = mock(CorsService.class);
    private final S3ClientProvider clientProvider = mock(S3ClientProvider.class);
    private final StorageGateway gateway = mock(StorageGateway.class);
    private final S3ConnectionService service = new S3ConnectionService(
            repository,
            mock(S3Service.class),
            mock(EncryptorService.class),
            connectionSecrets,
            corsService,
            clientProvider,
            mock(ConnectionRegionHints.class),
            mock(ApplicationEventPublisher.class));

    private final S3ConnectionEntity connection = new S3ConnectionEntity();

    @BeforeEach
    void ownedCustomEndpointConnection() {
        connection.setId(CONNECTION_ID);
        connection.setUserId(USER_ID);
        connection.setAccessKey("ak");
        connection.setServiceEndpoint(CUSTOM_ENDPOINT);
        when(repository.findByIdAndUserId(CONNECTION_ID, USER_ID)).thenReturn(Optional.of(connection));
        when(connectionSecrets.secretKeyOf(connection)).thenReturn("sk");
        when(clientProvider.getStorageGateway(connection, null)).thenReturn(gateway);
    }

    /** @param endpointRegion what the provider reads off the endpoint; empty for one it cannot read */
    private void onAws(Optional<String> endpointRegion) {
        when(clientProvider.isAwsConnection(connection)).thenReturn(true);
        when(clientProvider.endpointAwsRegion(connection)).thenReturn(endpointRegion);
        when(clientProvider.getRegionalStorageGateway(any(), anyString())).thenReturn(gateway);
    }

    private CreatedBucketDto create(String name, String region) {
        return service.createBucket(USER_ID, CONNECTION_ID, new CreateBucketRequest(name, region), ORIGIN);
    }

    private static void assertRefused(Runnable call, HttpStatusCode status, String code) {
        assertThatThrownBy(call::run)
                .isInstanceOf(BucketCreationException.class)
                .satisfies(e -> {
                    BucketCreationException refusal = (BucketCreationException) e;
                    assertThat(refusal.getStatusCode()).isEqualTo(status);
                    assertThat(refusal.getS3ErrorCode()).isEqualTo(code);
                });
    }

    // --- who may create ----------------------------------------------------------------------

    @Test
    void aConnectionTheCallerDoesNotOwnIsNotFound() {
        when(repository.findByIdAndUserId(CONNECTION_ID, USER_ID)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> create(NAME, null))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        verifyNoInteractions(gateway);
    }

    @Test
    void aScopedConnectionIsRefusedBeforeAnyRequest() {
        connection.setBucketPath("only-bucket/team/");

        assertRefused(() -> create(NAME, null), HttpStatus.FORBIDDEN, "ScopedConnection");
        verifyNoInteractions(gateway);
    }

    // --- what may be asked for ----------------------------------------------------------------

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(
            strings = {
                "  ",
                "ab",
                "Upper-case",
                "under_score",
                "-leading",
                "trailing-",
                ".leading",
                "trailing.",
                "two..dots",
                "192.168.1.10",
                "a-name-that-is-sixty-four-characters-long-which-is-one-too-many4"
            })
    void aNameS3WouldRefuseIsRefusedHere(String name) {
        assertRefused(() -> create(name, null), HttpStatus.BAD_REQUEST, "InvalidBucketName");
        verifyNoInteractions(gateway);
    }

    @ParameterizedTest
    @ValueSource(strings = {"abc", "my.bucket-1", "a-name-that-is-sixty-three-characters-long-which-is-the-maximum"})
    void aNameWithinS3sRulesIsSent(String name) {
        create(name, null);

        verify(gateway).createBucket(name, null);
    }

    // Region strings only reach a client once they are a known commercial region: an arbitrary
    // well-formed one would intern a Region, build a cached client and make a request.
    @ParameterizedTest
    @ValueSource(
            strings = {
                "aa-bbbb-123456",
                "eu-west",
                "EU-WEST-1",
                "eu_west_1",
                "cn-north-1",
                "us-gov-west-1",
                "eusc-de-east-1",
                "aws-global",
                "eu-west-1/x"
            })
    void onAwsARegionThatIsNotAKnownCommercialOneIsRefused(String region) {
        onAws(Optional.of("eu-central-1"));

        assertRefused(() -> create(NAME, region), HttpStatus.BAD_REQUEST, "InvalidLocationConstraint");
        verify(clientProvider, never()).getRegionalStorageGateway(any(), anyString());
        verifyNoInteractions(gateway);
    }

    // Each provider spells its own constraint, so a custom endpoint passes it through as given.
    @ParameterizedTest
    @ValueSource(
            strings = {
                "wnam",
                "us-west-004",
                "eu-central-1",
                "us-east-1",
                "Lab-Rack-7",
                "default:new-placement",
                "zone_group.placement",
                "a-constraint-that-runs-to-sixty-three-characters-it-is-the-max0"
            })
    void onACustomEndpointARequestedRegionIsSentAsTheConstraint(String region) {
        CreatedBucketDto created = create(NAME, region);

        verify(gateway).createBucket(NAME, region);
        verify(clientProvider, never()).getRegionalStorageGateway(any(), anyString());
        assertThat(created.region()).isEqualTo(region);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"   "})
    void onACustomEndpointNoRegionSendsNoConstraint(String region) {
        CreatedBucketDto created = create(NAME, region);

        verify(gateway).createBucket(NAME, null);
        assertThat(created.region()).isNull();
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "-leading",
                "eu west",
                ":leading",
                "<x/>",
                "eu-west-1/x",
                "a-constraint-that-runs-to-sixty-four-characters-it-is-one-over00"
            })
    void onACustomEndpointARegionOutsideThePlainCharsetIsRefused(String region) {
        assertRefused(() -> create(NAME, region), HttpStatus.BAD_REQUEST, "InvalidLocationConstraint");
        verifyNoInteractions(gateway);
    }

    // --- where it is sent ------------------------------------------------------------------------

    @Test
    void aCustomEndpointUsesTheConnectionsOwnGateway() {
        create(NAME, null);

        verify(clientProvider).getStorageGateway(connection, null);
        verify(clientProvider, never()).getRegionalStorageGateway(any(), anyString());
    }

    @Test
    void onAwsTheRequestedRegionPicksTheGatewayAndTheConstraint() {
        onAws(Optional.of("eu-central-1"));

        CreatedBucketDto created = create(NAME, "ap-southeast-2");

        verify(clientProvider).getRegionalStorageGateway(connection, "ap-southeast-2");
        verify(gateway).createBucket(NAME, "ap-southeast-2");
        assertThat(created.region()).isEqualTo("ap-southeast-2");
    }

    @Test
    void onAwsWithNoRegionAskedTheEndpointsOwnRegionIsUsed() {
        onAws(Optional.of("eu-central-1"));

        CreatedBucketDto created = create(NAME, null);

        verify(clientProvider).getRegionalStorageGateway(connection, "eu-central-1");
        verify(gateway).createBucket(NAME, "eu-central-1");
        assertThat(created.region()).isEqualTo("eu-central-1");
    }

    @Test
    void onTheGlobalEndpointWithNoRegionAskedItIsUsEast1WithNoConstraint() {
        onAws(Optional.of("us-east-1"));

        CreatedBucketDto created = create(NAME, null);

        verify(clientProvider).getRegionalStorageGateway(connection, "us-east-1");
        verify(gateway).createBucket(NAME, null);
        assertThat(created.region()).isEqualTo("us-east-1");
    }

    /** A FIPS or GovCloud endpoint, say: defaulting would create the bucket where no one chose. */
    @Test
    void onAnAwsEndpointWhoseRegionCannotBeReadARegionMustBeAsked() {
        onAws(Optional.empty());

        assertRefused(() -> create(NAME, null), HttpStatus.BAD_REQUEST, "InvalidLocationConstraint");
        verifyNoInteractions(gateway);
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "   "})
    void onAwsABlankRegionMeansTheEndpointsOwn(String region) {
        onAws(Optional.of("eu-central-1"));

        CreatedBucketDto created = create(NAME, region);

        verify(clientProvider).getRegionalStorageGateway(connection, "eu-central-1");
        assertThat(created.region()).isEqualTo("eu-central-1");
    }

    @Test
    void usEast1AskedForExplicitlyStillSendsNoConstraint() {
        onAws(Optional.of("eu-central-1"));

        create(NAME, "us-east-1");

        verify(gateway).createBucket(NAME, null);
    }

    // --- what the provider refuses ----------------------------------------------------------------

    // 400, 403 and 409 keep their status; any other 4xx becomes 400, because a 401 from this API
    // reads as an expired session and a 404 as a missing connection.
    @ParameterizedTest
    @CsvSource({
        "BucketAlreadyExists, 409, 409, BucketAlreadyExists",
        "AccessDenied, 403, 403, AccessDenied",
        ", 403, 403, AccessDenied",
        "InvalidBucketName, 400, 400, InvalidBucketName",
        "OperationAborted, 409, 409, OperationAborted",
        "InvalidToken, 401, 400, InvalidToken",
        "NoSuchKey, 404, 400, NoSuchKey",
        "ClientClosedRequest, 499, 400, ClientClosedRequest",
        "NotImplemented, 501, 501, NotImplemented",
        ", 501, 501, NotImplemented"
    })
    void aRefusalCarriesAStatusTheClientCanWord(String providerCode, int providerStatus, int status, String code) {
        doThrow(StorageException.service(providerCode, providerStatus, "refused", null))
                .when(gateway)
                .createBucket(NAME, null);

        assertRefused(() -> create(NAME, null), HttpStatusCode.valueOf(status), code);
    }

    @Test
    void aServerSideFailureIsRethrownUnchanged() {
        StorageException failure = StorageException.service("InternalError", 500, "boom", null);
        doThrow(failure).when(gateway).createBucket(NAME, null);

        assertThatThrownBy(() -> create(NAME, null)).isSameAs(failure);
    }

    @Test
    void aNetworkFailureIsRethrownUnchanged() {
        StorageException failure = StorageException.client(true, "unknown host", null);
        doThrow(failure).when(gateway).createBucket(NAME, null);

        assertThatThrownBy(() -> create(NAME, null)).isSameAs(failure);
    }

    // --- CORS -------------------------------------------------------------------------------------

    @Test
    void corsIsSetWhenTheConnectionAllowsItAndAnOriginCame() {
        connection.setCorsAllowed(true);
        CorsOutcome configured = CorsOutcome.of(NAME, CorsStatus.CONFIGURED);
        when(corsService.setCors(gateway, NAME, ORIGIN)).thenReturn(configured);

        CreatedBucketDto created = create(NAME, null);

        assertThat(created.cors()).isEqualTo(configured);
        verify(corsService, times(1)).setCors(gateway, NAME, ORIGIN);
    }

    @Test
    void corsIsNotTouchedWhenTheConnectionDoesNotAllowIt() {
        connection.setCorsAllowed(false);

        CreatedBucketDto created = create(NAME, null);

        assertThat(created.cors()).isNull();
        verifyNoInteractions(corsService);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"  "})
    void corsIsNotTouchedWithoutAnOrigin(String origin) {
        connection.setCorsAllowed(true);

        CreatedBucketDto created =
                service.createBucket(USER_ID, CONNECTION_ID, new CreateBucketRequest(NAME, null), origin);

        assertThat(created.cors()).isNull();
        verifyNoInteractions(corsService);
    }

    @ParameterizedTest
    @ValueSource(strings = {"NoSuchBucket", "OperationAborted"})
    void aCorsFailureWhileTheBucketPropagatesIsTriedOnceMore(String error) {
        connection.setCorsAllowed(true);
        CorsOutcome configured = CorsOutcome.of(NAME, CorsStatus.CONFIGURED);
        when(corsService.setCors(gateway, NAME, ORIGIN))
                .thenReturn(CorsOutcome.failed(NAME, error))
                .thenReturn(configured);

        CreatedBucketDto created = create(NAME, null);

        assertThat(created.cors()).isEqualTo(configured);
        verify(corsService, times(2)).setCors(gateway, NAME, ORIGIN);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"AccessDenied", "UnknownHost"})
    void anyOtherCorsFailureIsReportedWithoutARetry(String error) {
        connection.setCorsAllowed(true);
        CorsOutcome failed = CorsOutcome.failed(NAME, error);
        when(corsService.setCors(gateway, NAME, ORIGIN)).thenReturn(failed);

        CreatedBucketDto created = create(NAME, null);

        assertThat(created.cors()).isEqualTo(failed);
        verify(corsService, times(1)).setCors(gateway, NAME, ORIGIN);
    }

    @Test
    void aCorsFailureTwiceIsReportedAndTheBucketStillCreated() {
        connection.setCorsAllowed(true);
        CorsOutcome failed = CorsOutcome.failed(NAME, "NoSuchBucket");
        when(corsService.setCors(gateway, NAME, ORIGIN)).thenReturn(failed);

        CreatedBucketDto created = create(NAME, null);

        assertThat(created.name()).isEqualTo(NAME);
        assertThat(created.cors()).isEqualTo(failed);
        verify(corsService, times(2)).setCors(gateway, NAME, ORIGIN);
        // The connection's stored flag describes the connection, not this one bucket.
        assertThat(connection.isCorsAllowed()).isTrue();
        verify(repository, never()).save(any());
    }
}
