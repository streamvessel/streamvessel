package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.storage.ClientLeaser;
import com.streamvessel.be.service.storage.LeasedClient;
import com.streamvessel.be.service.storage.RegionHints;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.V2StorageGateway;
import java.lang.reflect.Field;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.time.Duration;
import java.util.Map;
import java.util.Optional;
import java.util.function.Consumer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.auth.credentials.AnonymousCredentialsProvider;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.awscore.exception.AwsErrorDetails;
import software.amazon.awssdk.core.client.config.ClientOverrideConfiguration;
import software.amazon.awssdk.http.SdkHttpResponse;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.DelegatingS3Client;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetBucketLocationResponse;
import software.amazon.awssdk.services.s3.model.S3Exception;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

/**
 * The built {@code S3Client} must actually carry the {@link S3ClientProvider.ClientTimeouts} the
 * caller asked for — every overload that takes none defaults to
 * {@link S3ClientProvider.ClientTimeouts#API}, and the transfer worker is the only caller that
 * passes its own, wider one.
 *
 * <p>The tests below pin: the client cache reuses by credentials/endpoint/timeouts, never
 * builds two for one key, never shares one across two genuinely different keys — the
 * credential-isolation case above all — and shutdown leaves nothing still usable behind it.
 */
class S3ClientProviderTest {

    private final ConnectionSecrets secrets = mock(ConnectionSecrets.class);
    private final S3ClientProvider provider = new S3ClientProvider(secrets, new StorageEndpointPolicy(true));
    private final S3ClientProvider strict = new S3ClientProvider(secrets, new StorageEndpointPolicy(false));

    @AfterEach
    void shutDownTheStrictProvider() {
        strict.shutdown();
    }

    // The endpoint is the user's to choose, so a strict client must never open a socket to
    // this machine. A real listener stands in for the actuator port, and it must see no connection.
    @Test
    void aStrictClientNeverConnectsToANonPublicEndpoint() throws Exception {
        try (ServerSocket listener = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            listener.setSoTimeout(200);
            StorageGateway gateway =
                    strict.createGeneralGateway("ak", "sk", "http://127.0.0.1:" + listener.getLocalPort(), null, null);

            assertThatThrownBy(gateway::listBuckets)
                    .isInstanceOf(StorageException.class)
                    .satisfies(e ->
                            assertThat(((StorageException) e).isUnknownHost()).isTrue());
            assertThatThrownBy(listener::accept).isInstanceOf(SocketTimeoutException.class);
        }
    }

    // The exposure probe sends unsigned requests with its own HTTP client, outside the SDK's
    // resolver, so a refused endpoint must come back unaddressable before any request is made.
    @Test
    void probeBaseUrl_isEmptyForAnEndpointThePolicyRefuses() {
        S3ConnectionEntity internal = new S3ConnectionEntity();
        internal.setServiceEndpoint("http://169.254.169.254");

        assertThat(strict.probeBaseUrl(internal, "bucket")).isEmpty();
        assertThat(provider.probeBaseUrl(internal, "bucket")).contains(URI.create("http://169.254.169.254/bucket"));
    }

    // Parsed the way the client parses it, so the host judged is the host dialled: no scheme means
    // https, exactly as toUri reads it.
    @Test
    void endpointRefusal_judgesTheEndpointAsTheClientWouldDialIt() {
        assertThat(strict.endpointRefusal("169.254.169.254:80"))
                .contains("The service endpoint must be reachable on the public internet");
        assertThat(strict.endpointRefusal("https://storage example"))
                .contains("The service endpoint is not a valid URL");
        assertThat(provider.endpointRefusal("http://169.254.169.254")).isEmpty();
    }

    @Test
    void stsEndpointRefusal_refusesWhatTheStsClientCouldNotOrMayNotDial() {
        assertThat(strict.stsEndpointRefusal("http://169.254.169.254"))
                .contains("The STS endpoint must be a public http or https URL");
        assertThat(strict.stsEndpointRefusal("http://[")).contains("The STS endpoint is not a valid URL");
        assertThat(provider.stsEndpointRefusal("sts.example.com:8443")).isEmpty();
    }

    // AWS endpoints, blank included, route to the SDK's own AWS hosts: the string is never dialled.
    @Test
    void endpointRefusal_doesNotJudgeAnAwsEndpoint() {
        assertThat(strict.endpointRefusal(null)).isEmpty();
        assertThat(strict.endpointRefusal("  ")).isEmpty();
        assertThat(strict.endpointRefusal("https://s3.eu-west-1.amazonaws.com")).isEmpty();
    }

    @Test
    void isCommercialAwsRegion_acceptsOnlyKnownRegionsOfTheCommercialPartition() {
        assertThat(S3ClientProvider.isCommercialAwsRegion("eu-west-2")).isTrue();
        assertThat(S3ClientProvider.isCommercialAwsRegion("us-east-1")).isTrue();
        assertThat(S3ClientProvider.isCommercialAwsRegion("ap-southeast-2")).isTrue();

        assertThat(S3ClientProvider.isCommercialAwsRegion(null)).isFalse();
        assertThat(S3ClientProvider.isCommercialAwsRegion("aa-bbbb-123456")).isFalse();
        assertThat(S3ClientProvider.isCommercialAwsRegion("EU-WEST-2")).isFalse();
        assertThat(S3ClientProvider.isCommercialAwsRegion("cn-north-1")).isFalse();
        assertThat(S3ClientProvider.isCommercialAwsRegion("us-gov-west-1")).isFalse();
        assertThat(S3ClientProvider.isCommercialAwsRegion("eusc-de-east-1")).isFalse();
        assertThat(S3ClientProvider.isCommercialAwsRegion("aws-global")).isFalse();
    }

    @Test
    void isAwsRegion_acceptsAKnownRegionOfAnyPartition() {
        assertThat(S3ClientProvider.isAwsRegion("eu-west-2")).isTrue();
        assertThat(S3ClientProvider.isAwsRegion("us-gov-west-1")).isTrue();
        assertThat(S3ClientProvider.isAwsRegion("cn-north-1")).isTrue();

        assertThat(S3ClientProvider.isAwsRegion(null)).isFalse();
        assertThat(S3ClientProvider.isAwsRegion("foo-bar-1")).isFalse();
        assertThat(S3ClientProvider.isAwsRegion("aws-global")).isFalse();
    }

    @Test
    void isAwsEndpoint_answersFalseForAnEndpointThatDoesNotParse() {
        assertThat(provider.isAwsEndpoint("bad host^")).isFalse();
        assertThat(provider.isAwsEndpoint("https://s3.eu-west-2.amazonaws.com")).isTrue();
        assertThat(provider.isAwsEndpoint(null)).isTrue();
    }

    @Test
    void endpointAwsRegion_readsTheRegionAnAwsEndpointSpellsOut() {
        assertThat(provider.endpointAwsRegion(connection("ak", "sk", "https://s3.eu-west-2.amazonaws.com")))
                .contains("eu-west-2");
        assertThat(provider.endpointAwsRegion(connection("ak", "sk", "s3-ap-southeast-2.amazonaws.com")))
                .contains("ap-southeast-2");
        assertThat(provider.endpointAwsRegion(connection("ak", "sk", "S3.EU-WEST-2.AMAZONAWS.COM")))
                .contains("eu-west-2");
    }

    @Test
    void endpointAwsRegion_isUsEast1ForTheRegionlessFormsSignedForIt() {
        assertThat(provider.endpointAwsRegion(connection("ak", "sk", ""))).contains("us-east-1");
        assertThat(provider.endpointAwsRegion(connection("ak", "sk", null))).contains("us-east-1");
        assertThat(provider.endpointAwsRegion(connection("ak", "sk", "https://s3.amazonaws.com")))
                .contains("us-east-1");
        assertThat(provider.endpointAwsRegion(connection("ak", "sk", "https://s3-external-1.amazonaws.com")))
                .contains("us-east-1");
        assertThat(provider.endpointAwsRegion(connection("ak", "sk", "https://my-bucket.s3.amazonaws.com")))
                .contains("us-east-1");
    }

    /** Defaulting to us-east-1 here would create the bucket somewhere the user never chose. */
    @Test
    void endpointAwsRegion_isEmptyForAnAwsHostWhoseRegionIsUnreadableOrNotCommercial() {
        assertThat(provider.endpointAwsRegion(connection("ak", "sk", "https://s3-fips.us-east-2.amazonaws.com")))
                .isEmpty();
        assertThat(provider.endpointAwsRegion(connection("ak", "sk", "https://s3.us-gov-west-1.amazonaws.com")))
                .isEmpty();
        assertThat(provider.endpointAwsRegion(connection("ak", "sk", "https://s3.aa-bbbb-9.amazonaws.com")))
                .isEmpty();
    }

    @Test
    void getRegionalStorageGateway_buildsAClientForThatRegion() {
        StorageGateway gateway = provider.getRegionalStorageGateway(unrestrictedConnection(), "eu-west-2");

        assertThat(gateway).isInstanceOf(V2StorageGateway.class);
        assertThat(clientOf(gateway).serviceClientConfiguration().region()).isEqualTo(Region.EU_WEST_2);
    }

    /** No second cached client for a region the connection's own client already signs for. */
    @Test
    void getRegionalStorageGateway_reusesTheConnectionsClientForTheRegionItsEndpointNames() {
        S3ConnectionEntity regional = connection("ak", "sk", "https://s3.eu-west-2.amazonaws.com");
        S3ConnectionEntity global = connection("ak2", "sk2", "");

        assertThat(clientOf(provider.getRegionalStorageGateway(regional, "eu-west-2")))
                .isSameAs(clientOf(provider.getStorageGateway(regional, null)));
        assertThat(clientOf(provider.getRegionalStorageGateway(global, "us-east-1")))
                .isSameAs(clientOf(provider.getStorageGateway(global, null)));
        assertThat(clientOf(provider.getRegionalStorageGateway(global, "eu-west-2")))
                .isNotSameAs(clientOf(provider.getStorageGateway(global, null)));
    }

    @Test
    void getRegionalStorageGateway_wrapsAScopedConnectionAsGetStorageGatewayDoes() {
        S3ConnectionEntity scoped = unrestrictedConnection();
        scoped.setBucketPath("mybucket/team/");

        assertThat(provider.getRegionalStorageGateway(scoped, "eu-west-2")).isInstanceOf(ScopedStorageGateway.class);
    }

    @Test
    void getRegionalStorageGateway_refusesARegionOutsideTheCommercialPartition() {
        assertThatThrownBy(() -> provider.getRegionalStorageGateway(unrestrictedConnection(), "aa-bbbb-123456"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    /** A save reads this to decide whether to compare the ETag itself; see ProviderCapabilities. */
    @Test
    void aGatewayCarriesWhatItsProviderHonours() {
        assertThat(provider.createGeneralGateway("ak", "sk", "", null, null)
                        .capabilities()
                        .honoursIfMatch())
                .isTrue();
        assertThat(provider.createGeneralGateway("ak", "sk", "https://s3.example.com", null, null)
                        .capabilities()
                        .honoursIfMatch())
                .isFalse();
    }

    /** What makes a signed upload link create-only; Azure's endpoint is no AWS one. */
    @Test
    void anAzureConnectionHonoursIfNoneMatch() {
        S3ConnectionEntity azure = new S3ConnectionEntity();
        azure.setConnector(Connector.AZURE);
        azure.setServiceEndpoint("https://account.blob.core.windows.net");

        assertThat(provider.capabilitiesOf(azure).honoursIfNoneMatch()).isTrue();
    }

    // Bucket creation builds its gateway for https://s3.<region>.amazonaws.com and relies on this
    // to sign and send in that region, including one whose number runs past a single digit.
    @Test
    void aRegionalAwsEndpointBuildsAClientForThatRegion() {
        assertThat(clientOf(provider.createGeneralGateway("ak", "sk", "https://s3.eu-west-2.amazonaws.com", null, null))
                        .serviceClientConfiguration()
                        .region())
                .isEqualTo(Region.EU_WEST_2);
        assertThat(clientOf(provider.createGeneralGateway(
                                "ak", "sk", "https://s3.ap-southeast-10.amazonaws.com", null, null))
                        .serviceClientConfiguration()
                        .region())
                .isEqualTo(Region.of("ap-southeast-10"));
    }

    @Test
    void createGeneralGateway_defaultsToTheApiTimeouts() {
        StorageGateway gateway = provider.createGeneralGateway("ak", "sk", "https://s3.example.com", null, null);

        assertThat(overrideConfigurationOf(gateway).apiCallTimeout())
                .contains(S3ClientProvider.ClientTimeouts.API.apiCallTimeout());
        assertThat(overrideConfigurationOf(gateway).apiCallAttemptTimeout())
                .contains(S3ClientProvider.ClientTimeouts.API.apiCallAttemptTimeout());
    }

    @Test
    void getStorageGateway_withNoTimeoutsGiven_alsoDefaultsToTheApiTimeouts() {
        StorageGateway gateway = provider.getStorageGateway(unrestrictedConnection(), "bucket");

        assertThat(overrideConfigurationOf(gateway).apiCallTimeout())
                .contains(S3ClientProvider.ClientTimeouts.API.apiCallTimeout());
        assertThat(overrideConfigurationOf(gateway).apiCallAttemptTimeout())
                .contains(S3ClientProvider.ClientTimeouts.API.apiCallAttemptTimeout());
    }

    /**
     * The worker's own gateway construction must carry its own bound, not silently fall back to
     * the short one every other caller gets — proving one client built for the worker cannot be
     * confused with one built for a short API call, and vice versa.
     */
    @Test
    void getStorageGateway_withExplicitTimeouts_carriesThemInsteadOfTheApiDefault() {
        S3ClientProvider.ClientTimeouts workerTimeouts =
                new S3ClientProvider.ClientTimeouts(Duration.ofSeconds(225), Duration.ofSeconds(150));

        StorageGateway gateway = provider.getStorageGateway(unrestrictedConnection(), "bucket", workerTimeouts);

        assertThat(overrideConfigurationOf(gateway).apiCallTimeout()).contains(Duration.ofSeconds(225));
        assertThat(overrideConfigurationOf(gateway).apiCallAttemptTimeout()).contains(Duration.ofSeconds(150));
        // Not the API's bound, which would silently defeat the point of asking for a wider one.
        assertThat(overrideConfigurationOf(gateway).apiCallTimeout())
                .isNotEqualTo(S3ClientProvider.ClientTimeouts.API.apiCallTimeout());
    }

    // --- the client cache ----------------------------------------------------------------

    @Test
    void twoCallsForTheSameConnectionReuseOneClient() {
        S3ConnectionEntity connection = unrestrictedConnection();

        S3Client first = clientOf(provider.getStorageGateway(connection, "bucket"));
        S3Client second = clientOf(provider.getStorageGateway(connection, "bucket"));

        assertThat(second).isSameAs(first);
    }

    @Test
    void twoDifferentConnectionsNeverShareAClient() {
        S3ConnectionEntity a = connection("ak-a", "sk-a", "https://s3.example.com");
        S3ConnectionEntity b = connection("ak-b", "sk-b", "https://s3.example.com");

        S3Client clientA = clientOf(provider.getStorageGateway(a, "bucket"));
        S3Client clientB = clientOf(provider.getStorageGateway(b, "bucket"));

        assertThat(clientA).isNotSameAs(clientB);
    }

    /**
     * The case that matters most: a stored row whose decrypted secret changes between two calls —
     * exactly what a credential rotation looks like from this class's side — must never hand the
     * second call a client built for the first secret. A cache keyed on anything looser than the
     * full credential (say, access key and endpoint alone, since those can stay the same across a
     * rotation) would pass every other test here and still fail this one.
     */
    @Test
    void aRotatedSecretNeverReusesTheClientBuiltForTheOldOne() {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setAccessKey("ak");
        connection.setSecretKey("encrypted");
        connection.setServiceEndpoint("https://s3.example.com");
        when(secrets.secretKeyOf(connection)).thenReturn("old-secret").thenReturn("new-secret");

        S3Client beforeRotation = clientOf(provider.getStorageGateway(connection, "bucket"));
        S3Client afterRotation = clientOf(provider.getStorageGateway(connection, "bucket"));

        assertThat(afterRotation).isNotSameAs(beforeRotation);
    }

    @Test
    void apiAndWorkerTimeoutsNeverShareAClientForTheSameConnection() {
        S3ConnectionEntity connection = unrestrictedConnection();
        S3ClientProvider.ClientTimeouts workerTimeouts =
                new S3ClientProvider.ClientTimeouts(Duration.ofSeconds(225), Duration.ofSeconds(150));

        S3Client apiClient = clientOf(provider.getStorageGateway(connection, "bucket"));
        S3Client workerClient = clientOf(provider.getStorageGateway(connection, "bucket", workerTimeouts));

        assertThat(workerClient).isNotSameAs(apiClient);
    }

    /**
     * Scoping is decided fresh per call and is never part of the cache key, so a scoped and an
     * unscoped connection that share credentials must share the underlying client while each still
     * gets the wrapper appropriate to it — one plain, one a {@link ScopedStorageGateway}.
     */
    @Test
    void aScopedAndAnUnscopedConnectionSharingCredentialsShareTheUnderlyingClient() {
        when(secrets.secretKeyOf(any())).thenReturn("sk");
        S3ConnectionEntity unscoped = new S3ConnectionEntity();
        unscoped.setAccessKey("ak");
        unscoped.setServiceEndpoint("https://s3.example.com");
        S3ConnectionEntity scoped = new S3ConnectionEntity();
        scoped.setAccessKey("ak");
        scoped.setServiceEndpoint("https://s3.example.com");
        scoped.setBucketPath("mybucket/team/");

        StorageGateway unscopedGateway = provider.getStorageGateway(unscoped, "bucket");
        StorageGateway scopedGateway = provider.getStorageGateway(scoped, "bucket");

        assertThat(unscopedGateway).isNotInstanceOf(ScopedStorageGateway.class);
        assertThat(scopedGateway).isInstanceOf(ScopedStorageGateway.class);
        assertThat(clientOf(scopedGateway)).isSameAs(clientOf(unscopedGateway));
    }

    /** Eviction and thread-safety are pinned generically in {@link BoundedCloseableCacheTest};
     *  this only has to prove shutdown never leaves a since-closed client reachable afterward. */
    @Test
    void shutdownStopsServingTheClientsItClosed() {
        S3ConnectionEntity connection = unrestrictedConnection();
        S3Client beforeShutdown = clientOf(provider.getStorageGateway(connection, "bucket"));

        provider.shutdown();
        S3Client afterShutdown = clientOf(provider.getStorageGateway(connection, "bucket"));

        assertThat(afterShutdown).isNotSameAs(beforeShutdown);
    }

    // --- the actual release methods -----------------------------------------------
    // BoundedCloseableCacheTest proves the cache calls close() on what it evicts or shuts down; these
    // prove that call actually reaches the real S3Client/S3Presigner rather than stopping short.

    @Test
    void clientBundle_close_closesBothTheClientAndThePresigners() {
        S3Client mockClient = mock(S3Client.class);
        S3ClientProvider.PresignerSource mockPresigners = mock(S3ClientProvider.PresignerSource.class);
        S3ClientProvider.ClientBundle bundle = new S3ClientProvider.ClientBundle(
                mockClient,
                mockPresigners,
                S3ClientProvider.ConnectionCredentials.of(AwsBasicCredentials.create("k", "s")));

        bundle.close();

        verify(mockClient).close();
        verify(mockPresigners).close();
    }

    @Test
    void fixedPresigner_close_closesTheRealPresignerItWraps() {
        S3Presigner mockPresigner = mock(S3Presigner.class);
        S3ClientProvider.FixedPresigner fixed =
                new S3ClientProvider.FixedPresigner(mockPresigner, "us-east-1", region -> mockPresigner);

        fixed.close();

        verify(mockPresigner).close();
    }

    @Test
    void awsBucketPresigners_close_closesEveryPresignerItBuilt() throws ReflectiveOperationException {
        S3ClientProvider.AwsBucketPresigners presigners = new S3ClientProvider.AwsBucketPresigners(
                AnonymousCredentialsProvider.create(), mock(S3Client.class), Region.US_EAST_1);
        S3Presigner mockPresigner = mock(S3Presigner.class);
        // Populated the way buildForBucket would, without a real GetBucketLocation call: close()
        // has to reach every presigner this instance is holding, not just ones built through apply().
        byRegionOf(presigners).get("us-east-1", region -> mockPresigner);

        presigners.close();

        verify(mockPresigner).close();
    }

    private static S3ClientProvider.RegionPresigners byRegionOf(S3ClientProvider.AwsBucketPresigners presigners)
            throws ReflectiveOperationException {
        Field field = S3ClientProvider.AwsBucketPresigners.class.getDeclaredField("byRegion");
        field.setAccessible(true);
        return (S3ClientProvider.RegionPresigners) field.get(presigners);
    }

    // --- the probe target (maintenance bucket exposure, task B1) ---------------------------------
    // probeUrl must reuse resolveTarget/buildClient's own custom-endpoint-vs-AWS inference rather
    // than a second one, so the probe always asks the host and addressing style the connection's
    // own client would have used.

    @Test
    void probeUrl_forACustomEndpoint_usesThatEndpointsHostWithPathStyle() {
        URI url = provider.probeUrl("https://s3.idrivee2.com", "my-bucket", Region.US_EAST_1);

        assertThat(url.getHost()).isEqualTo("s3.idrivee2.com");
        assertThat(url.getPath()).isEqualTo("/my-bucket");
    }

    @Test
    void probeUrl_forACustomEndpointWithAPathPrefix_preservesThatPrefix() {
        URI url = provider.probeUrl("https://gateway.example.com/s3", "my-bucket", Region.US_EAST_1);

        assertThat(url.getHost()).isEqualTo("gateway.example.com");
        assertThat(url.getPath()).isEqualTo("/s3/my-bucket");
    }

    @Test
    void probeUrl_forAnAwsConnection_usesTheRegionalVirtualHost() {
        URI url = provider.probeUrl("https://s3.eu-central-1.amazonaws.com", "my-bucket", Region.EU_CENTRAL_1);

        assertThat(url.getHost()).isEqualTo("my-bucket.s3.eu-central-1.amazonaws.com");
    }

    @Test
    void probeUrl_forABlankServiceEndpoint_stillYieldsAnAwsTarget() {
        URI url = provider.probeUrl(null, "my-bucket", Region.AP_SOUTHEAST_2);

        assertThat(url.getHost()).isEqualTo("my-bucket.s3.ap-southeast-2.amazonaws.com");
    }

    // --- probeUrl: a dotted bucket is path-style -----------------------------
    // AWS serves *.s3.<region>.<suffix>, a wildcard one label deep, so a dotted bucket as a
    // virtual host is two labels and that certificate does not cover it — both probes would fail
    // the TLS handshake. Mirrors the frontend's awsVirtualHost (exposure-probe-url.ts) exactly.

    @Test
    void probeUrl_forADottedBucket_isPathStyle() {
        URI url = provider.probeUrl(null, "my.bucket", Region.EU_CENTRAL_1);

        assertThat(url.getHost()).isEqualTo("s3.eu-central-1.amazonaws.com");
        assertThat(url.getPath()).isEqualTo("/my.bucket");
    }

    @Test
    void probeUrl_forADotlessBucket_staysVirtualHosted() {
        URI url = provider.probeUrl(null, "my-bucket", Region.EU_CENTRAL_1);

        assertThat(url.getHost()).isEqualTo("my-bucket.s3.eu-central-1.amazonaws.com");
    }

    // --- probeUrl: partition-aware host (final review I2) ------------------------------------------
    // amazonaws.com is the commercial suffix only. cn-* and eusc-* are served under a different
    // one, and probing them at amazonaws.com reaches a host that is not the bucket's — it can
    // only fail. Mirrors the frontend's awsHostSuffix (exposure-probe-url.ts) exactly.

    @Test
    void probeUrl_forAChinaRegion_usesTheChinaPartitionSuffix() {
        URI url = provider.probeUrl(null, "my-bucket", Region.of("cn-north-1"));

        assertThat(url.getHost()).isEqualTo("my-bucket.s3.cn-north-1.amazonaws.com.cn");
    }

    @Test
    void probeUrl_forAEuSovereignRegion_usesTheEuscPartitionSuffix() {
        URI url = provider.probeUrl(null, "my-bucket", Region.of("eusc-de-east-1"));

        assertThat(url.getHost()).isEqualTo("my-bucket.s3.eusc-de-east-1.amazonaws.eu");
    }

    /** GovCloud has no separate suffix — only its region label sets it apart from commercial. */
    @Test
    void probeUrl_forAGovCloudRegion_pinsTheCommercialSuffix() {
        URI url = provider.probeUrl(null, "my-bucket", Region.of("us-gov-west-1"));

        assertThat(url.getHost()).isEqualTo("my-bucket.s3.us-gov-west-1.amazonaws.com");
    }

    @Test
    void probeUrl_forAnOrdinaryCommercialRegion_usesTheCommercialSuffix() {
        URI url = provider.probeUrl(null, "my-bucket", Region.of("ap-northeast-1"));

        assertThat(url.getHost()).isEqualTo("my-bucket.s3.ap-northeast-1.amazonaws.com");
    }

    // --- probeUrl: the region guard (final review I3) ---------------------------------------------
    // One of a region's two sources is data off the wire (x-amz-bucket-region), so it is held to
    // the same PLAIN_BUCKET-style rule before it is interpolated into a host, mirroring the
    // frontend's PLAIN_REGION (exposure-probe-url.ts).

    @Test
    void probeUrl_refusesARegionContainingASlash() {
        assertThatThrownBy(() -> provider.probeUrl(null, "my-bucket", Region.of("us-east-1/evil.example")))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void probeUrl_refusesARegionContainingADot() {
        assertThatThrownBy(() -> provider.probeUrl(null, "my-bucket", Region.of("evil.example")))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void probeUrl_acceptsAnOrdinaryRegion() {
        URI url = provider.probeUrl(null, "my-bucket", Region.of("us-east-1"));

        assertThat(url.getHost()).isEqualTo("my-bucket.s3.us-east-1.amazonaws.com");
    }

    // --- probeRegion (maintenance bucket exposure, task B1) ---------------------------------------
    // Empty means "cannot address this bucket" to BucketExposureService, so a custom endpoint —
    // which never needs a region — must never answer empty, and an AWS connection must answer
    // empty rather than hand back a guess. The AWS branch (confirmedAwsRegion) is tested directly
    // against a mocked S3Client below; probeRegion's own custom-endpoint branch is exercised
    // end-to-end here because it never leases a client far enough to touch the network.

    @Test
    void probeRegion_forACustomEndpoint_isPresentWithoutConsultingAnyRegionLookup() {
        S3ConnectionEntity connection = connection("ak", "sk", "https://s3.idrivee2.com");

        assertThat(provider.probeRegion(connection, "my-bucket")).isPresent();
    }

    @Test
    void confirmedAwsRegion_isPresentWhenTheRegionIsConfirmed() {
        S3Client mockClient = mock(S3Client.class);
        when(mockClient.getBucketLocation(any(Consumer.class)))
                .thenReturn(GetBucketLocationResponse.builder()
                        .locationConstraint("eu-west-2")
                        .build());
        S3ClientProvider.AwsBucketPresigners presigners =
                new S3ClientProvider.AwsBucketPresigners(AnonymousCredentialsProvider.create(), mockClient, null);

        Optional<Region> region = S3ClientProvider.confirmedAwsRegion(presigners, "my-bucket");

        assertThat(region).contains(Region.of("eu-west-2"));
    }

    @Test
    void confirmedAwsRegion_isEmptyWhenTheRegionIsOnlyAGuess() {
        S3Client mockClient = mock(S3Client.class);
        when(mockClient.getBucketLocation(any(Consumer.class))).thenThrow(accessDenied());
        when(mockClient.headBucket(any(Consumer.class))).thenThrow(accessDenied());
        S3ClientProvider.AwsBucketPresigners presigners =
                new S3ClientProvider.AwsBucketPresigners(AnonymousCredentialsProvider.create(), mockClient, null);

        assertThat(S3ClientProvider.confirmedAwsRegion(presigners, "my-bucket")).isEmpty();
    }

    @Test
    void confirmedAwsRegion_isEmptyForAConnectionWhosePresignersAreNotTheAwsKind() {
        S3ClientProvider.FixedPresigner presigners = new S3ClientProvider.FixedPresigner(
                mock(S3Presigner.class), "us-east-1", region -> mock(S3Presigner.class));

        assertThat(S3ClientProvider.confirmedAwsRegion(presigners, "my-bucket")).isEmpty();
    }

    // --- a region the connection chose ---------------------------------------------------------

    @Test
    void aChosenRegionOutranksTheHintsAndTheRegionTheHostNames() {
        ConnectionRegionHints regionHints = mock(ConnectionRegionHints.class);
        when(regionHints.of(any()))
                .thenAnswer(inv -> new RegionHints("eu-de-2", Map.of("photos", "eu-de-2"), (bucket, region) -> {}));
        S3ClientProvider hinted = new S3ClientProvider(secrets, new StorageEndpointPolicy(true), regionHints);
        S3ConnectionEntity chosen = connection("ak", "sk", "https://s3api-eu-ro-1.runpod.io");
        chosen.setRegion("eu-cz-1");
        S3ConnectionEntity unchosen = connection("ak", "sk", "https://s3api-eu-ro-1.runpod.io");
        try {
            assertThat(hinted.getStorageGateway(chosen, null).presignGet("photos", "a.jpg", 5, null, null))
                    .contains("%2Feu-cz-1%2Fs3%2F");
            assertThat(hinted.getStorageGateway(unchosen, null).presignGet("photos", "a.jpg", 5, null, null))
                    .contains("%2Feu-de-2%2Fs3%2F");
        } finally {
            hinted.shutdown();
        }
    }

    /** The cached client is keyed on credentials, so a chosen region must travel with the lease, not the client. */
    @Test
    void customConnectionsSharingCredentialsShareTheClientButEachSignsForItsOwnRegion() {
        S3ConnectionEntity czech = connection("ak", "sk", "https://s3.example.com");
        czech.setRegion("eu-cz-1");
        S3ConnectionEntity german = connection("ak", "sk", "https://s3.example.com");
        german.setRegion("eu-de-2");
        S3ConnectionEntity unchosen = connection("ak", "sk", "https://s3.example.com");

        String czechUrl = provider.getStorageGateway(czech, null).presignGet("photos", "a.jpg", 5, null, null);
        String germanUrl = provider.getStorageGateway(german, null).presignGet("photos", "a.jpg", 5, null, null);

        assertThat(czechUrl).contains("%2Feu-cz-1%2Fs3%2F");
        assertThat(germanUrl).contains("%2Feu-de-2%2Fs3%2F");
        assertThat(clientOf(provider.getStorageGateway(czech, null)))
                .isSameAs(clientOf(provider.getStorageGateway(german, null)))
                .isSameAs(clientOf(provider.getStorageGateway(unchosen, null)));
        assertThat(clientOf(provider.getStorageGateway(unchosen, null))
                        .serviceClientConfiguration()
                        .region())
                .isEqualTo(Region.US_EAST_1);
    }

    @Test
    void anAwsConnectionsChosenRegionIsItsClientsHomeRegion() {
        S3ConnectionEntity chosen = connection("ak", "sk", "");
        chosen.setRegion("eu-west-2");
        S3ConnectionEntity named = connection("ak", "sk", "https://s3.eu-west-1.amazonaws.com");
        named.setRegion("eu-central-1");
        S3ConnectionEntity unchosen = connection("ak", "sk", "");

        S3Client chosenClient = clientOf(provider.getStorageGateway(chosen, null));
        S3Client unchosenClient = clientOf(provider.getStorageGateway(unchosen, null));

        assertThat(chosenClient.serviceClientConfiguration().region()).isEqualTo(Region.EU_WEST_2);
        assertThat(clientOf(provider.getStorageGateway(named, null))
                        .serviceClientConfiguration()
                        .region())
                .isEqualTo(Region.EU_CENTRAL_1);
        assertThat(unchosenClient.serviceClientConfiguration().region()).isEqualTo(Region.US_EAST_1);
        assertThat(unchosenClient).isNotSameAs(chosenClient);
    }

    @Test
    void endpointAwsRegion_isTheChosenRegionWhenItIsACommercialOne() {
        S3ConnectionEntity chosen = connection("ak", "sk", "https://s3.eu-west-1.amazonaws.com");
        chosen.setRegion("eu-west-2");
        S3ConnectionEntity unknown = connection("ak", "sk", "");
        unknown.setRegion("eu-cz-1");

        assertThat(provider.endpointAwsRegion(chosen)).contains("eu-west-2");
        assertThat(provider.endpointAwsRegion(unknown)).isEmpty();
    }

    @Test
    void theConnectionTestsGatewaySignsForTheRegionItWasGiven() {
        String url = provider.createGeneralGateway("ak", "sk", "https://s3.example.com", "eu-cz-1", null)
                .presignGet("photos", "a.jpg", 5, null, null);

        assertThat(url).contains("%2Feu-cz-1%2Fs3%2F");
    }

    private static S3Exception accessDenied() {
        return (S3Exception) S3Exception.builder()
                .statusCode(403)
                .awsErrorDetails(AwsErrorDetails.builder()
                        .errorCode("AccessDenied")
                        .sdkHttpResponse(SdkHttpResponse.builder()
                                .statusCode(403)
                                .headers(Map.of())
                                .build())
                        .build())
                .build();
    }

    private S3ConnectionEntity unrestrictedConnection() {
        return connection("ak", "sk", "https://s3.example.com");
    }

    private S3ConnectionEntity connection(String accessKey, String secretKey, String endpoint) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setAccessKey(accessKey);
        connection.setSecretKey("encrypted");
        connection.setServiceEndpoint(endpoint);
        when(secrets.secretKeyOf(connection)).thenReturn(secretKey);
        return connection;
    }

    /** {@link V2StorageGateway} deliberately exposes no accessor for its {@code S3Client} — this
     *  reaches in only to confirm the configuration this test exists to pin. */
    private static ClientOverrideConfiguration overrideConfigurationOf(StorageGateway gateway) {
        return clientOf(gateway).serviceClientConfiguration().overrideConfiguration();
    }

    /**
     * Unwraps a {@link ScopedStorageGateway} first, since only the {@link V2StorageGateway}
     * underneath ever holds a {@link ClientLeaser}. {@code V2StorageGateway} leases fresh per call
     * rather than holding one client, so this leases just long enough to read the identity of the
     * client behind it and releases immediately — a peek, not a hold, since holding it here would
     * itself keep an entry alive and defeat the eviction/shutdown tests below.
     */
    private static S3Client clientOf(StorageGateway gateway) {
        try {
            StorageGateway target = gateway;
            if (target instanceof ScopedStorageGateway) {
                Field delegateField = ScopedStorageGateway.class.getDeclaredField("delegate");
                delegateField.setAccessible(true);
                target = (StorageGateway) delegateField.get(target);
            }
            Field field = V2StorageGateway.class.getDeclaredField("leaser");
            field.setAccessible(true);
            ClientLeaser leaser = (ClientLeaser) field.get(target);
            LeasedClient leased = leaser.lease();
            try {
                // A custom endpoint's lease wraps the cached client to correct its region per call.
                return leased.client() instanceof DelegatingS3Client wrapper
                        ? (S3Client) wrapper.delegate()
                        : leased.client();
            } finally {
                leased.close();
            }
        } catch (ReflectiveOperationException e) {
            throw new AssertionError(e);
        }
    }
}
