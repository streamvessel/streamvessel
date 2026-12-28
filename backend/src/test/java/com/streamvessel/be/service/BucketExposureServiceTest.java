package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.BucketExposureDto;
import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.BucketExposureService.AnonymousProbeClient;
import com.streamvessel.be.service.BucketExposureService.ProbeAnswer;
import com.streamvessel.be.service.BucketExposureService.ProbeFailure;
import com.streamvessel.be.service.BucketExposureService.ProbedKey;
import com.streamvessel.be.service.BucketExposureService.Reading;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import software.amazon.awssdk.core.exception.SdkClientException;

/**
 * Two concerns, mirroring the split in the frontend's {@code bucket-exposure.spec.ts} and {@code
 * S3LocalService.checkExposure}'s own specs:
 *
 * The verdict mapping ({@code listingVerdict}/{@code objectVerdict}) is asserted directly,
 * against the same cases the frontend spec uses, so the two mappings cannot silently drift.
 *
 * The service's own wiring — region confirmation gates every request, a failed key selection
 * still lets the listing probe answer, a key is percent-encoded per path segment and a {@code
 * .}/{@code ..} segment is skipped outright — is asserted through a fake {@link
 * AnonymousProbeClient}, the seam this class exists to make possible: this project has no
 * WireMock or MockWebServer ({@code build.gradle}), so nothing here answers a real socket.
 */
@ExtendWith(MockitoExtension.class)
class BucketExposureServiceTest {

    private static final String BUCKET = "my-bucket";
    private static final URI BASE = URI.create("https://my-bucket.s3.us-east-1.amazonaws.com");
    private static final Instant NOW = Instant.parse("2026-09-21T12:00:00Z");
    private static final ProbedKey KEY = new ProbedKey("video/clip.mp4", 12345L, "\"abc123\"");

    @Mock
    private S3ClientProvider clientProvider;

    @Mock
    private AnonymousProbeClient probeClient;

    @Mock
    private StorageGateway gateway;

    private S3ConnectionEntity connection;
    private BucketExposureService service;

    @BeforeEach
    void setUp() {
        connection = new S3ConnectionEntity();
        connection.setServiceEndpoint("");
        service = new BucketExposureService(clientProvider, probeClient, Clock.fixed(NOW, ZoneOffset.UTC));
    }

    // --- verdict mapping: listing ---------------------------------------------

    @Test
    void listingVerdict_readsPublicOnlyWhenTheAnswerIsXml() {
        assertThat(BucketExposureService.listingVerdict(answer(200, null, null, "application/xml")))
                .isEqualTo(Reading.of("public"));
        assertThat(BucketExposureService.listingVerdict(answer(200, null, null, "text/html")))
                .isEqualTo(Reading.unknown("inconclusive"));
        assertThat(BucketExposureService.listingVerdict(answer(200, null, null, null)))
                .isEqualTo(Reading.unknown("inconclusive"));
    }

    @Test
    void listingVerdict_readsAnExplicitRefusalAsPrivateAndNothingElse() {
        assertThat(BucketExposureService.listingVerdict(answer(403, null, null, null)))
                .isEqualTo(Reading.of("private"));
        assertThat(BucketExposureService.listingVerdict(answer(401, null, null, null)))
                .isEqualTo(Reading.of("private"));
        assertThat(BucketExposureService.listingVerdict(answer(404, null, null, null)))
                .isEqualTo(Reading.unknown("status"));
        assertThat(BucketExposureService.listingVerdict(answer(400, null, null, null)))
                .isEqualTo(Reading.unknown("status"));
        assertThat(BucketExposureService.listingVerdict(answer(405, null, null, null)))
                .isEqualTo(Reading.unknown("status"));
        assertThat(BucketExposureService.listingVerdict(answer(501, null, null, null)))
                .isEqualTo(Reading.unknown("status"));
        // Never chased (followRedirects(NEVER)): a 3xx arrives here as a plain status.
        assertThat(BucketExposureService.listingVerdict(answer(302, null, null, null)))
                .isEqualTo(Reading.unknown("status"));
    }

    @Test
    void listingVerdict_carriesTheProbeFailureThroughWhenNothingCameBack() {
        assertThat(BucketExposureService.listingVerdict(failed(ProbeFailure.TIMEOUT)))
                .isEqualTo(Reading.unknown("timeout"));
        assertThat(BucketExposureService.listingVerdict(failed(ProbeFailure.NETWORK)))
                .isEqualTo(Reading.unknown("network"));
    }

    // --- verdict mapping: objects ---------------------------------------------

    @Test
    void objectVerdict_readsPublicOnlyWhenTheAnswerCorroboratesTheProbedKey() {
        assertThat(BucketExposureService.objectVerdict(answer(206, null, "bytes 0-0/12345", null), KEY))
                .isEqualTo(Reading.of("public"));
        assertThat(BucketExposureService.objectVerdict(answer(200, "\"abc123\"", null, null), KEY))
                .isEqualTo(Reading.of("public"));
        assertThat(BucketExposureService.objectVerdict(answer(200, "W/\"abc123\"", null, null), KEY))
                .isEqualTo(Reading.of("public"));
        // The frontend strips the weak marker case-insensitively (/^W\//i); so must this.
        assertThat(BucketExposureService.objectVerdict(answer(200, "w/\"abc123\"", null, null), KEY))
                .isEqualTo(Reading.of("public"));
        assertThat(BucketExposureService.objectVerdict(answer(206, null, "bytes 0-0/999", null), KEY))
                .isEqualTo(Reading.unknown("inconclusive"));
        assertThat(BucketExposureService.objectVerdict(answer(200, "\"other\"", null, null), KEY))
                .isEqualTo(Reading.unknown("inconclusive"));
        assertThat(BucketExposureService.objectVerdict(answer(200, null, null, "text/html"), KEY))
                .isEqualTo(Reading.unknown("inconclusive"));
    }

    /** BL-2/BL-3 in the frontend suite: a probed key the listing recorded no size or ETag for
     *  must never read as corroborated — that is what let a bare 200 read {@code public} with no
     *  evidence at all. */
    @Test
    void objectVerdict_neverCorroboratesAKeyTheListingRecordedNoEvidenceFor() {
        ProbedKey noEvidence = new ProbedKey("video/clip.mp4", null, null);
        assertThat(BucketExposureService.objectVerdict(answer(200, null, null, null), noEvidence))
                .isEqualTo(Reading.unknown("inconclusive"));
        assertThat(BucketExposureService.objectVerdict(answer(200, null, null, "text/html"), noEvidence))
                .isEqualTo(Reading.unknown("inconclusive"));
        assertThat(BucketExposureService.objectVerdict(answer(200, "\"abc123\"", null, null), noEvidence))
                .isEqualTo(Reading.unknown("inconclusive"));
        // S3's unsatisfied-total form, "bytes 0-0/*", names no size to compare against.
        assertThat(BucketExposureService.objectVerdict(answer(206, null, "bytes 0-0/*", null), KEY))
                .isEqualTo(Reading.unknown("inconclusive"));
    }

    /** Two empty ETags are equal as strings and prove nothing. */
    @Test
    void objectVerdict_doesNotLetABareETagCorroborateAnotherBareETag() {
        ProbedKey bareEtag = new ProbedKey("k.bin", 99L, "\"\"");
        assertThat(BucketExposureService.objectVerdict(answer(200, "\"\"", null, null), bareEtag))
                .isEqualTo(Reading.unknown("inconclusive"));
        assertThat(BucketExposureService.objectVerdict(answer(200, "W/\"\"", null, null), bareEtag))
                .isEqualTo(Reading.unknown("inconclusive"));
    }

    /** A pathologically long, or merely too-large, digit run in {@code Content-Range} must read
     *  {@code inconclusive}, never throw — mirrors the frontend's {@code Number()}, which
     *  saturates to {@code Infinity} on the same input and so never corroborates either. */
    @Test
    void objectVerdict_readsAnOverlongContentRangeTotalAsInconclusiveRatherThanThrowing() {
        String wayTooLong = "9".repeat(30);
        assertThat(BucketExposureService.objectVerdict(answer(206, null, "bytes 0-0/" + wayTooLong, null), KEY))
                .isEqualTo(Reading.unknown("inconclusive"));
        // 19 digits of 9 still overflows Long.MAX_VALUE (~9.2e18) — exercises the NumberFormatException
        // path specifically, not just the regex's digit-count bound.
        String nineteenNines = "9".repeat(19);
        assertThat(BucketExposureService.objectVerdict(answer(206, null, "bytes 0-0/" + nineteenNines, null), KEY))
                .isEqualTo(Reading.unknown("inconclusive"));
    }

    @Test
    void objectVerdict_readsAnExplicitRefusalAsPrivate() {
        assertThat(BucketExposureService.objectVerdict(answer(401, null, null, null), KEY))
                .isEqualTo(Reading.of("private"));
        assertThat(BucketExposureService.objectVerdict(answer(403, null, null, null), KEY))
                .isEqualTo(Reading.of("private"));
    }

    @Test
    void objectVerdict_carriesTheProbeFailureThroughWhenNothingCameBack() {
        assertThat(BucketExposureService.objectVerdict(failed(ProbeFailure.TIMEOUT), KEY))
                .isEqualTo(Reading.unknown("timeout"));
        assertThat(BucketExposureService.objectVerdict(failed(ProbeFailure.NETWORK), KEY))
                .isEqualTo(Reading.unknown("network"));
    }

    // --- key selection ---------------------------------------------------------

    @Test
    void isProbableKey_skipsFolderMarkersAndDotSegments() {
        assertThat(BucketExposureService.isProbableKey("video/clip.mp4")).isTrue();
        assertThat(BucketExposureService.isProbableKey("folder/")).isFalse();
        assertThat(BucketExposureService.isProbableKey(".")).isFalse();
        assertThat(BucketExposureService.isProbableKey("..")).isFalse();
        assertThat(BucketExposureService.isProbableKey("a/./b")).isFalse();
        assertThat(BucketExposureService.isProbableKey("a/../b")).isFalse();
        assertThat(BucketExposureService.isProbableKey(null)).isFalse();
        assertThat(BucketExposureService.isProbableKey("")).isFalse();
    }

    // --- key encoding ------------------------------------------------------------

    @Test
    void encodeKeyPath_percentEncodesEachSegmentIndependently() {
        assertThat(BucketExposureService.encodeKeyPath("a/b")).isEqualTo("a/b");
        assertThat(BucketExposureService.encodeKeyPath("a#b/c")).isEqualTo("a%23b/c");
        assertThat(BucketExposureService.encodeKeyPath("a?b/c")).isEqualTo("a%3Fb/c");
        assertThat(BucketExposureService.encodeKeyPath("a b/c")).isEqualTo("a%20b/c");
        assertThat(BucketExposureService.encodeKeyPath("a+b/c")).isEqualTo("a%2Bb/c");
    }

    // --- checkExposure: addressability ------------------------------------------

    /**
     * The guard that must run before the bucket ever reaches a host: {@code probeUrl}'s AWS
     * branch interpolates {@code bucket} straight into {@code
     * "https://%s.s3.%s.amazonaws.com".formatted(bucket, ...)} with no escaping, so
     * {@code "evil.example/"} would otherwise dial {@code evil.example}. Asserts zero
     * interactions with {@code clientProvider} at all — this must be refused before
     * {@code probeBaseUrl} is even called, since that reaches the network with the name too.
     */
    @Test
    void checkExposure_withAnInvalidBucketName_isUnaddressableAndMakesNoRequestAtAll() {
        for (String invalid : List.of("evil.example/", "a?b", "a#b", "a b", "", "-leading-dash")) {
            BucketExposureDto dto = service.checkExposure(connection, invalid);
            assertThat(dto.listing()).as("bucket=[%s]", invalid).isEqualTo("unknown");
            assertThat(dto.listingReason()).as("bucket=[%s]", invalid).isEqualTo("unaddressable");
            assertThat(dto.objects()).as("bucket=[%s]", invalid).isEqualTo("unknown");
            assertThat(dto.objectsReason()).as("bucket=[%s]", invalid).isEqualTo("unaddressable");
        }
        verifyNoInteractions(clientProvider);
        verifyNoInteractions(probeClient);
    }

    /**
     * A GitHub or Drive connection is refused with the connector named, the 400 every other
     * bucket operation gives, and before anything reaches the provider. Without the guard the
     * connection's secret lookup threw that same refusal inside {@code probeBaseUrl}, whose catch
     * turned it into an {@code unaddressable} reading that said nothing about why.
     */
    @Test
    void checkExposure_onAConnectionThatIsNotS3_isRefusedNamingTheConnectorAndMakesNoRequest() {
        connection.setConnector(Connector.DRIVE);

        assertThatThrownBy(() -> service.checkExposure(connection, BUCKET))
                .isInstanceOfSatisfying(ResponseStatusException.class, refused -> {
                    assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
                    assertThat(refused.getReason()).contains("drive");
                });
        verifyNoInteractions(clientProvider);
        verifyNoInteractions(probeClient);
    }

    /**
     * Empty from {@code probeBaseUrl} is every "cannot address this bucket" case at once — an
     * unconfirmed region, an endpoint that cannot be built into a URL, and anything {@code
     * resolveRegion} throws instead of answering. They were three stubs here while this service
     * asked for the region itself; the region is an AWS SDK type and may not cross that seam
     * ({@code McpSdkSeamTest}), so the provider folds them and this asserts what is left.
     */
    @Test
    void checkExposure_whenThereIsNowhereSafeToSend_isUnaddressableAndMakesNoRequest() {
        when(clientProvider.probeBaseUrl(connection, BUCKET)).thenReturn(Optional.empty());

        BucketExposureDto dto = service.checkExposure(connection, BUCKET);

        assertThat(dto.listing()).isEqualTo("unknown");
        assertThat(dto.listingReason()).isEqualTo("unaddressable");
        assertThat(dto.objects()).isEqualTo("unknown");
        assertThat(dto.objectsReason()).isEqualTo("unaddressable");
        assertThat(dto.probedKey()).isNull();
        verifyNoInteractions(probeClient);
        verify(clientProvider, never()).getStorageGateway(any(ConnectionAccess.class), any(Grant.class), any());
    }

    /**
     * {@code AwsBucketPresigners.resolveRegion} rethrows every non-{@code AccessDenied} {@code
     * S3Exception} and never catches {@code SdkClientException} — a deleted bucket, a name AWS
     * itself refuses, or an unreachable host all throw rather than answering empty. {@code
     * probeBaseUrl} catches those itself now, so this pins the other half: {@code checkExposure}
     * answers rather than throwing even if one ever escapes it. Its contract is that a probe
     * outcome never arrives as an exception, and that must not rest on a collaborator's promise.
     */
    @Test
    void checkExposure_whenTheProviderThrows_isUnaddressableAndMakesNoRequest() {
        when(clientProvider.probeBaseUrl(connection, BUCKET)).thenThrow(SdkClientException.create("unreachable"));

        BucketExposureDto dto = service.checkExposure(connection, BUCKET);

        assertThat(dto.listing()).isEqualTo("unknown");
        assertThat(dto.listingReason()).isEqualTo("unaddressable");
        assertThat(dto.objects()).isEqualTo("unknown");
        assertThat(dto.objectsReason()).isEqualTo("unaddressable");
        verifyNoInteractions(probeClient);
        verify(clientProvider, never()).getStorageGateway(any(ConnectionAccess.class), any(Grant.class), any());
    }

    /** The SSRF guard this one request needs. */
    @Test
    void checkExposure_whenTheBuiltUrlIsNotHttpOrHttps_isUnaddressableAndMakesNoRequest() {
        when(clientProvider.probeBaseUrl(connection, BUCKET)).thenReturn(Optional.of(URI.create("file:///etc/passwd")));

        BucketExposureDto dto = service.checkExposure(connection, BUCKET);

        assertThat(dto.listing()).isEqualTo("unknown");
        assertThat(dto.listingReason()).isEqualTo("unaddressable");
        verifyNoInteractions(probeClient);
    }

    /**
     * {@code java.net.URI} accepts an authority-less {@code https:/bucket}, which {@code
     * probeUrl}'s custom-endpoint branch builds from a stored endpoint like {@code https:/foo} —
     * a plausible typo for {@code https://foo}. Its scheme is genuinely https, so a scheme-only
     * guard passed it through to {@code HttpRequest.newBuilder}, which throws {@code
     * IllegalArgumentException} for the undefined host — an exception the probe client does not
     * catch, so it escaped as a 500 from the REST endpoint and a generic error from the MCP tool
     * where a reading was promised.
     */
    @Test
    void checkExposure_whenTheBuiltUrlHasNoHost_isUnaddressableAndMakesNoRequest() {
        when(clientProvider.probeBaseUrl(connection, BUCKET)).thenReturn(Optional.of(URI.create("https:/bucket")));

        BucketExposureDto dto = service.checkExposure(connection, BUCKET);

        assertThat(dto.listing()).isEqualTo("unknown");
        assertThat(dto.listingReason()).isEqualTo("unaddressable");
        assertThat(dto.objects()).isEqualTo("unknown");
        assertThat(dto.objectsReason()).isEqualTo("unaddressable");
        verifyNoInteractions(probeClient);
    }

    // --- checkExposure: key selection and the objects reading -------------------

    @Test
    void checkExposure_onAnEmptyBucket_stillProbesTheListingAndReportsObjectsEmpty() {
        givenAddressable();
        when(gateway.listPage(BUCKET, "", null, 10, null)).thenReturn(new ObjectPage(List.of(), List.of(), null));
        when(probeClient.get(eq(listingUrl()), eq(Map.of())))
                .thenReturn(new ProbeAnswer(200, null, null, "application/xml", null));

        BucketExposureDto dto = service.checkExposure(connection, BUCKET);

        assertThat(dto.listing()).isEqualTo("public");
        assertThat(dto.objects()).isEqualTo("unknown");
        assertThat(dto.objectsReason()).isEqualTo("empty");
        assertThat(dto.probedKey()).isNull();
        verify(probeClient, times(1)).get(any(), any());
    }

    /** A denied key-selection listing — the common case on a least-privilege connection — is not
     *  itself an exposure reading: it leaves the objects reading {@code empty} and lets the
     *  listing probe answer for itself. */
    @Test
    void checkExposure_whenKeySelectionIsDenied_stillProbesTheListingAndReportsObjectsEmpty() {
        givenAddressable();
        when(gateway.listPage(BUCKET, "", null, 10, null))
                .thenThrow(StorageException.service("AccessDenied", 403, "denied", null));
        when(probeClient.get(eq(listingUrl()), eq(Map.of()))).thenReturn(new ProbeAnswer(403, null, null, null, null));

        BucketExposureDto dto = service.checkExposure(connection, BUCKET);

        assertThat(dto.listing()).isEqualTo("private");
        assertThat(dto.objects()).isEqualTo("unknown");
        assertThat(dto.objectsReason()).isEqualTo("empty");
    }

    /**
     * Defensive fold, not the everyday case: whatever gateway {@code getStorageGateway} hands
     * back, a {@code ScopeDeniedException} out of key selection must read {@code empty} on the
     * objects reading the same way a denied listing does, not 403 out of this method.
     */
    @Test
    void checkExposure_whenKeySelectionThrowsScopeDenied_stillProbesTheListingAndReportsObjectsEmpty() {
        givenAddressable();
        when(gateway.listPage(BUCKET, "", null, 10, null)).thenThrow(ScopeDeniedException.outOfScope());
        when(probeClient.get(eq(listingUrl()), eq(Map.of()))).thenReturn(new ProbeAnswer(403, null, null, null, null));

        BucketExposureDto dto = service.checkExposure(connection, BUCKET);

        assertThat(dto.listing()).isEqualTo("private");
        assertThat(dto.objects()).isEqualTo("unknown");
        assertThat(dto.objectsReason()).isEqualTo("empty");
    }

    /**
     * The fix for final review I1: a prefix-scoped connection's own scope prefix — not
     * null/root — is what key selection asks the gateway to list, mirroring the frontend's
     * {@code S3LocalService.selectProbeKey} passing {@code scopeRoot(storageDescriptor)}. Before
     * this fix, {@code ScopedStorageGateway.listPage} refused the root-prefix request this
     * method asked for on every prefix-scoped connection, so the objects probe never ran.
     */
    @Test
    void checkExposure_forAScopedConnection_selectsAKeyWithinTheConnectionsOwnPrefix() {
        connection.setBucketPath(BUCKET + "/docs");
        givenAddressable();
        S3ObjectBrief real = new S3ObjectBrief(BUCKET, "docs/report.pdf", 12345L, null);
        when(gateway.listPage(BUCKET, "docs/", null, 10, null))
                .thenReturn(new ObjectPage(List.of(real), List.of(), null));
        when(probeClient.get(eq(listingUrl()), eq(Map.of())))
                .thenReturn(new ProbeAnswer(200, null, null, "application/xml", null));
        when(probeClient.get(eq(URI.create(BASE + "/docs/report.pdf")), eq(Map.of("Range", "bytes=0-0"))))
                .thenReturn(new ProbeAnswer(206, null, "bytes 0-0/12345", null, null));

        BucketExposureDto dto = service.checkExposure(connection, BUCKET);

        assertThat(dto.probedKey()).isEqualTo("docs/report.pdf");
        assertThat(dto.objects()).isEqualTo("public");
    }

    /**
     * The prefix layer of an MCP token's grant. A token granted {@code my-bucket/team/} on a
     * connection that reaches the whole bucket passes the tool's per-bucket check, and key
     * selection used to list from the connection's own scope — the bucket root here — so the
     * {@code probedKey} it reported could be any key in the bucket. {@code outside/other.pdf}
     * sorts first and carries the larger size, so it is exactly what that listing would have
     * picked; the root listing is stubbed leniently to show that, and must never be asked for.
     */
    @Test
    void checkExposure_withATokenGrantNarrowerThanTheConnection_selectsAKeyInsideTheGrantOnly() {
        Grant teamOnly = new Grant(List.of(new ShareScope(BUCKET, "team/", SharePermission.READ)));
        when(clientProvider.probeBaseUrl(connection, BUCKET)).thenReturn(Optional.of(BASE));
        when(clientProvider.getStorageGateway(ConnectionAccess.asOwner(connection), teamOnly, BUCKET))
                .thenReturn(gateway);
        S3ObjectBrief outside = new S3ObjectBrief(BUCKET, "outside/other.pdf", 99999L, null);
        S3ObjectBrief inside = new S3ObjectBrief(BUCKET, "team/report.pdf", 12345L, null);
        lenient()
                .when(gateway.listPage(BUCKET, "", null, 10, null))
                .thenReturn(new ObjectPage(List.of(outside, inside), List.of(), null));
        when(gateway.listPage(BUCKET, "team/", null, 10, null))
                .thenReturn(new ObjectPage(List.of(inside), List.of(), null));
        when(probeClient.get(any(), any())).thenReturn(new ProbeAnswer(403, null, null, null, null));

        BucketExposureDto dto = service.checkExposure(connection, BUCKET, teamOnly);

        assertThat(dto.probedKey()).isEqualTo("team/report.pdf");
        verify(gateway, never()).listPage(BUCKET, "", null, 10, null);
        verify(probeClient, never()).get(eq(URI.create(BASE + "/outside/other.pdf")), any());
    }

    @Test
    void checkExposure_skipsFolderMarkersAndDotSegmentKeysAndProbesTheFirstRealOne() {
        givenAddressable();
        S3ObjectBrief marker = new S3ObjectBrief(BUCKET, "folder/", 0L, null);
        S3ObjectBrief dotSegment = new S3ObjectBrief(BUCKET, "a/../secret.txt", 5L, null);
        S3ObjectBrief real = new S3ObjectBrief(BUCKET, "video/clip.mp4", 12345L, null);
        when(gateway.listPage(BUCKET, "", null, 10, null))
                .thenReturn(new ObjectPage(List.of(marker, dotSegment, real), List.of(), null));
        when(probeClient.get(eq(listingUrl()), eq(Map.of())))
                .thenReturn(new ProbeAnswer(200, null, null, "application/xml", null));
        when(probeClient.get(eq(URI.create(BASE + "/video/clip.mp4")), eq(Map.of("Range", "bytes=0-0"))))
                .thenReturn(new ProbeAnswer(206, null, "bytes 0-0/12345", null, null));

        BucketExposureDto dto = service.checkExposure(connection, BUCKET);

        assertThat(dto.probedKey()).isEqualTo("video/clip.mp4");
        assertThat(dto.objects()).isEqualTo("public");
    }

    // A zero-byte marker like '.keep' answers 416 to a ranged GET, which reads unknown/status —
    // silently hiding a bucket that is not listable but does serve its real objects.
    @Test
    void checkExposure_prefersALaterKeyWithAPositiveSizeOverAnEarlierZeroByteOne() {
        givenAddressable();
        S3ObjectBrief marker = new S3ObjectBrief(BUCKET, ".keep", 0L, null);
        S3ObjectBrief real = new S3ObjectBrief(BUCKET, "team/report.pdf", 12345L, null);
        when(gateway.listPage(BUCKET, "", null, 10, null))
                .thenReturn(new ObjectPage(List.of(marker, real), List.of(), null));
        when(probeClient.get(eq(listingUrl()), eq(Map.of()))).thenReturn(new ProbeAnswer(403, null, null, null, null));
        when(probeClient.get(eq(URI.create(BASE + "/team/report.pdf")), eq(Map.of("Range", "bytes=0-0"))))
                .thenReturn(new ProbeAnswer(206, null, "bytes 0-0/12345", null, null));

        BucketExposureDto dto = service.checkExposure(connection, BUCKET);

        assertThat(dto.probedKey()).isEqualTo("team/report.pdf");
        assertThat(dto.objects()).isEqualTo("public");
    }

    @Test
    void checkExposure_stillProbesTheFirstKeyWhenEveryCandidateIsZeroByte_corroboratingBySize() {
        givenAddressable();
        S3ObjectBrief first = new S3ObjectBrief(BUCKET, ".keep", 0L, null);
        S3ObjectBrief second = new S3ObjectBrief(BUCKET, "other.keep", 0L, null);
        when(gateway.listPage(BUCKET, "", null, 10, null))
                .thenReturn(new ObjectPage(List.of(first, second), List.of(), null));
        when(probeClient.get(eq(listingUrl()), eq(Map.of()))).thenReturn(new ProbeAnswer(403, null, null, null, null));
        when(probeClient.get(eq(URI.create(BASE + "/.keep")), eq(Map.of("Range", "bytes=0-0"))))
                .thenReturn(new ProbeAnswer(206, null, "bytes 0-0/0", null, null));

        BucketExposureDto dto = service.checkExposure(connection, BUCKET);

        assertThat(dto.probedKey()).isEqualTo(".keep");
        assertThat(dto.objects()).isEqualTo("public");
    }

    @Test
    void checkExposure_excludesFolderMarkersAndDotSegmentsAheadOfTheSizePreference() {
        givenAddressable();
        S3ObjectBrief folderMarker = new S3ObjectBrief(BUCKET, "team/", 0L, null);
        S3ObjectBrief dotSegment = new S3ObjectBrief(BUCKET, "a/../secret.txt", 999L, null);
        S3ObjectBrief zeroByteReal = new S3ObjectBrief(BUCKET, ".keep", 0L, null);
        when(gateway.listPage(BUCKET, "", null, 10, null))
                .thenReturn(new ObjectPage(List.of(folderMarker, dotSegment, zeroByteReal), List.of(), null));
        when(probeClient.get(any(), any())).thenReturn(new ProbeAnswer(403, null, null, null, null));

        BucketExposureDto dto = service.checkExposure(connection, BUCKET);

        // The dot-segment key carries the larger size, but it is structurally excluded before
        // size is ever consulted, so the zero-byte survivor is what gets probed.
        assertThat(dto.probedKey()).isEqualTo(".keep");
    }

    @Test
    void checkExposure_encodesTheProbedKeyPerPathSegment() {
        givenAddressable();
        S3ObjectBrief odd = new S3ObjectBrief(BUCKET, "a#b/c d.txt", 5L, null);
        when(gateway.listPage(BUCKET, "", null, 10, null)).thenReturn(new ObjectPage(List.of(odd), List.of(), null));
        when(probeClient.get(any(), any())).thenReturn(new ProbeAnswer(403, null, null, null, null));

        service.checkExposure(connection, BUCKET);

        ArgumentCaptor<URI> url = ArgumentCaptor.forClass(URI.class);
        verify(probeClient).get(url.capture(), eq(Map.of("Range", "bytes=0-0")));
        assertThat(url.getValue().toString()).isEqualTo(BASE + "/a%23b/c%20d.txt");
    }

    @Test
    void checkExposure_stampsCheckedAtFromTheInjectedClock() {
        givenAddressable();
        when(gateway.listPage(BUCKET, "", null, 10, null)).thenReturn(new ObjectPage(List.of(), List.of(), null));
        when(probeClient.get(any(), any())).thenReturn(new ProbeAnswer(403, null, null, null, null));

        BucketExposureDto dto = service.checkExposure(connection, BUCKET);

        assertThat(dto.checkedAt()).isEqualTo(NOW.toString());
    }

    // --- the two probes run concurrently, not one after the other -----------------

    @Test
    void checkExposure_withAProbedKey_issuesBothProbes() {
        givenAddressable();
        S3ObjectBrief real = new S3ObjectBrief(BUCKET, KEY.key(), KEY.size(), null);
        when(gateway.listPage(BUCKET, "", null, 10, null)).thenReturn(new ObjectPage(List.of(real), List.of(), null));
        when(probeClient.get(any(), any())).thenReturn(new ProbeAnswer(403, null, null, null, null));

        service.checkExposure(connection, BUCKET);

        verify(probeClient, times(1)).get(eq(listingUrl()), eq(Map.of()));
        verify(probeClient, times(1)).get(eq(URI.create(BASE + "/" + KEY.key())), eq(Map.of("Range", "bytes=0-0")));
    }

    /**
     * The proof of concurrency: the listing probe is blocked on a latch this test controls, and
     * the object probe's own call is verified while that latch is still held — so it was
     * never awaited behind the listing probe settling.
     */
    @Test
    void checkExposure_issuesTheObjectProbeWithoutWaitingForTheListingProbeToSettle() throws Exception {
        givenAddressable();
        S3ObjectBrief real = new S3ObjectBrief(BUCKET, KEY.key(), KEY.size(), null);
        when(gateway.listPage(BUCKET, "", null, 10, null)).thenReturn(new ObjectPage(List.of(real), List.of(), null));
        CountDownLatch releaseListing = new CountDownLatch(1);
        when(probeClient.get(eq(listingUrl()), eq(Map.of()))).thenAnswer(invocation -> {
            releaseListing.await(2, TimeUnit.SECONDS);
            return new ProbeAnswer(403, null, null, null, null);
        });
        when(probeClient.get(eq(URI.create(BASE + "/" + KEY.key())), eq(Map.of("Range", "bytes=0-0"))))
                .thenReturn(new ProbeAnswer(403, null, null, null, null));

        CompletableFuture<BucketExposureDto> pending =
                CompletableFuture.supplyAsync(() -> service.checkExposure(connection, BUCKET));
        verify(probeClient, timeout(1000))
                .get(eq(URI.create(BASE + "/" + KEY.key())), eq(Map.of("Range", "bytes=0-0")));

        releaseListing.countDown();
        BucketExposureDto dto = pending.get(2, TimeUnit.SECONDS);
        assertThat(dto.probedKey()).isEqualTo(KEY.key());
    }

    @Test
    void checkExposure_onAnEmptyBucket_issuesOnlyTheListingProbe() {
        givenAddressable();
        when(gateway.listPage(BUCKET, "", null, 10, null)).thenReturn(new ObjectPage(List.of(), List.of(), null));
        when(probeClient.get(eq(listingUrl()), eq(Map.of())))
                .thenReturn(new ProbeAnswer(200, null, null, "application/xml", null));

        service.checkExposure(connection, BUCKET);

        verify(probeClient, times(1)).get(any(), any());
    }

    // --- the production HTTP seam's configuration ---------------------------------

    // Nothing above this line touches a socket: the verdict table and the service's wiring run
    // against the fake AnonymousProbeClient. These drive the production client against a real
    // listener on loopback, which only a permissive policy may reach.

    // The probe resolves through the policy on every connect, so no earlier check can be
    // raced by a DNS answer that changes in between.
    @Test
    void httpAnonymousProbeClient_neverConnectsToANonPublicAddress() throws Exception {
        try (ServerSocket listener = new ServerSocket(0, 1, InetAddress.getLoopbackAddress());
                var client = new BucketExposureService.HttpAnonymousProbeClient(
                        new StorageEndpointPolicy(false), Duration.ofSeconds(2))) {
            listener.setSoTimeout(200);

            ProbeAnswer answer = client.get(URI.create("http://127.0.0.1:" + listener.getLocalPort() + "/b"), Map.of());

            assertThat(answer.failure()).isEqualTo(ProbeFailure.NETWORK);
            assertThatThrownBy(listener::accept).isInstanceOf(SocketTimeoutException.class);
        }
    }

    @Test
    void httpAnonymousProbeClient_reportsARedirectWithoutFollowingIt() throws Exception {
        try (ServerSocket listener = new ServerSocket(0, 2, InetAddress.getLoopbackAddress());
                var client = new BucketExposureService.HttpAnonymousProbeClient(
                        new StorageEndpointPolicy(true), Duration.ofSeconds(2))) {
            String location = "http://127.0.0.1:" + listener.getLocalPort() + "/elsewhere";
            CompletableFuture<String> request = answerOnce(
                    listener, "HTTP/1.1 302 Found\r\nLocation: " + location + "\r\nContent-Length: 0\r\n\r\n");

            ProbeAnswer answer = client.get(
                    URI.create("http://127.0.0.1:" + listener.getLocalPort() + "/b"), Map.of("Range", "bytes=0-0"));

            assertThat(answer.status()).isEqualTo(302);
            assertThat(request.get(2, TimeUnit.SECONDS)).startsWith("GET /b ").containsIgnoringCase("range: bytes=0-0");
            listener.setSoTimeout(200);
            assertThatThrownBy(listener::accept).isInstanceOf(SocketTimeoutException.class);
        }
    }

    // The socket timeout bounds each read; a host trickling its headers must still be cut off.
    @Test
    void httpAnonymousProbeClient_boundsTheWholeExchange() throws Exception {
        try (ServerSocket listener = new ServerSocket(0, 1, InetAddress.getLoopbackAddress());
                var client = new BucketExposureService.HttpAnonymousProbeClient(
                        new StorageEndpointPolicy(true), Duration.ofMillis(500))) {
            Thread.ofVirtual().start(() -> {
                try (Socket socket = listener.accept()) {
                    OutputStream out = socket.getOutputStream();
                    out.write("HTTP/1.1 200 OK\r\n".getBytes(StandardCharsets.US_ASCII));
                    for (int i = 0; i < 100; i++) {
                        out.write("X-Slow: y\r\n".getBytes(StandardCharsets.US_ASCII));
                        out.flush();
                        Thread.sleep(100);
                    }
                } catch (Exception closedByTheClient) {
                    // expected once the probe gives up
                }
            });
            long started = System.nanoTime();

            ProbeAnswer answer = client.get(URI.create("http://127.0.0.1:" + listener.getLocalPort() + "/b"), Map.of());

            assertThat(answer.failure()).isEqualTo(ProbeFailure.TIMEOUT);
            assertThat(Duration.ofNanos(System.nanoTime() - started)).isLessThan(Duration.ofSeconds(3));
        }
    }

    /** Accepts one connection, answers it with {@code response}, and hands back the request head. */
    private static CompletableFuture<String> answerOnce(ServerSocket listener, String response) {
        CompletableFuture<String> head = new CompletableFuture<>();
        Thread.ofVirtual().start(() -> {
            try (Socket socket = listener.accept()) {
                BufferedReader in =
                        new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
                StringBuilder lines = new StringBuilder();
                for (String line = in.readLine(); line != null && !line.isEmpty(); line = in.readLine()) {
                    lines.append(line).append('\n');
                }
                socket.getOutputStream().write(response.getBytes(StandardCharsets.US_ASCII));
                socket.getOutputStream().flush();
                head.complete(lines.toString());
            } catch (Exception e) {
                head.completeExceptionally(e);
            }
        });
        return head;
    }

    // --- helpers -----------------------------------------------------------------

    private void givenAddressable() {
        when(clientProvider.probeBaseUrl(connection, BUCKET)).thenReturn(Optional.of(BASE));
        // The REST form of the call: the owner, restricted by nothing beyond the connection's
        // own bucketPath, which is what the two-argument checkExposure passes.
        when(clientProvider.getStorageGateway(ConnectionAccess.asOwner(connection), Grant.UNRESTRICTED, BUCKET))
                .thenReturn(gateway);
    }

    private static URI listingUrl() {
        return URI.create(BASE + "?list-type=2&max-keys=1");
    }

    private static ProbeAnswer answer(int status, String etag, String contentRange, String contentType) {
        return new ProbeAnswer(status, etag, contentRange, contentType, null);
    }

    private static ProbeAnswer failed(ProbeFailure failure) {
        return new ProbeAnswer(0, null, null, null, failure);
    }
}
