package com.streamvessel.be.service;

import com.streamvessel.be.controller.dto.BucketExposureDto;
import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.GuardedHttp;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.util.BucketPath;
import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

/**
 * Two unsigned requests against one bucket, answering what an anonymous caller can read — the
 * cloud-connection half of the exposure check. {@code S3LocalService.checkExposure} in the web app is
 * the device half, against the identical table of verdicts.
 *
 * Two rules this class exists to keep: a probe that does not complete reads {@code unknown}, never
 * {@code private} — only an explicit {@code 401}/{@code 403} earns {@code private} — and a bare
 * {@code 200}/{@code 206} is never proof by itself: {@code public} requires the answer to
 * corroborate against what the account's own authenticated listing already knows about the probed
 * key (a {@code Content-Type} containing {@code xml} for the listing reading; a {@code Content-Range} naming the key's
 * recorded size, or a matching {@code ETag}, for the objects reading).
 *
 * An unconfirmed region — {@link S3ClientProvider#probeBaseUrl} answering empty — makes both
 * readings {@code unknown}/{@code unaddressable} and issues no request at all: this service must
 * never sign or send to a host nobody vouched for. Every request that is made connects only to an
 * address {@link StorageEndpointPolicy} judged, refuses a redirect and reads no body (see {@link
 * HttpAnonymousProbeClient}); the objects probe's key is percent-encoded per path
 * segment, and a key carrying a {@code .}/{@code ..} path segment is skipped outright before any
 * request is built — see {@link #isProbableKey}.
 */
@Service
public class BucketExposureService {

    /**
     * The whole exchange, connect to response headers; the body is never read (see {@link
     * HttpAnonymousProbeClient#get}). The two probes run concurrently (see {@link #checkExposure})
     * precisely so a bucket that is timing out costs one wait of this length, not two back to back.
     */
    private static final Duration PROBE_TIMEOUT = Duration.ofSeconds(5);

    /** Mirrors the frontend's {@code MaxKeys: 10} in {@code selectProbeKey}
     *  (s3-local.service.ts) — enough to step past a short run of folder markers while staying a
     *  single, cheap page. */
    private static final int KEY_SELECTION_PAGE_SIZE = 10;

    private static final String PUBLIC = "public";
    private static final String PRIVATE = "private";
    private static final String UNKNOWN = "unknown";

    /**
     * A bucket label this service is willing to interpolate into a host — mirrors the frontend's
     * {@code PLAIN_BUCKET} (exposure-probe-url.ts) exactly. A {@code /}, {@code ?}, {@code #},
     * {@code @} or space in a label steers {@link S3ClientProvider#probeUrl}'s AWS branch at a
     * different host than the one the caller named; deliberately wider than AWS's own naming
     * rule (which forbids uppercase and underscores), since other providers allow both and
     * rejecting a legitimate bucket would leave this feature permanently blank for it.
     */
    private static final Pattern PLAIN_BUCKET = Pattern.compile("^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,61}[A-Za-z0-9])?$");

    /** Whether {@code bucket} passes {@link #PLAIN_BUCKET} — the one bucket-name rule, shared with log ingest. */
    public static boolean isPlainBucket(String bucket) {
        return bucket != null && PLAIN_BUCKET.matcher(bucket).matches();
    }

    private final S3ClientProvider clientProvider;
    /**
     * Where the listing probe runs while this thread takes the object probe. Virtual, not the
     * common {@code ForkJoinPool} {@code supplyAsync} would pick by default: the work is a
     * blocking HTTP exchange of up to {@link #PROBE_TIMEOUT}, the common pool is sized to
     * {@code cores - 1} and already carries this codebase's {@code parallel()} streams, and on a
     * one-vCPU deployment its parallelism is 1 — which makes {@code supplyAsync} fall back to a
     * fresh unpooled platform thread per call, unbounded across concurrent callers. This app runs
     * {@code spring.threads.virtual.enabled=true} and {@code TransferWorker} already takes this
     * same executor for the same reason. No shutdown hook: a virtual-thread-per-task executor
     * holds no platform threads to release.
     */
    private final ExecutorService probes = Executors.newVirtualThreadPerTaskExecutor();

    private final AnonymousProbeClient probeClient;
    private final Clock clock;

    @Autowired
    public BucketExposureService(S3ClientProvider clientProvider, StorageEndpointPolicy endpointPolicy, Clock clock) {
        this(clientProvider, new HttpAnonymousProbeClient(endpointPolicy, PROBE_TIMEOUT), clock);
    }

    /**
     * Test seam: a fake {@link AnonymousProbeClient} in place of the real socket. This project
     * carries no WireMock or MockWebServer ({@code build.gradle}), so
     * {@code BucketExposureServiceTest} constructs this directly rather than answering a real
     * network call.
     */
    BucketExposureService(S3ClientProvider clientProvider, AnonymousProbeClient probeClient, Clock clock) {
        this.clientProvider = clientProvider;
        this.probeClient = probeClient;
        this.clock = clock;
    }

    @PreDestroy
    void shutdown() throws Exception {
        if (probeClient instanceof AutoCloseable closeable) {
            closeable.close();
        }
    }

    /**
     * What an anonymous caller can read from {@code bucket} on {@code connection}. Never throws
     * for a probe outcome — every way the two unsigned requests can fail to answer, or fail to
     * reach the bucket at all, arrives as a reading with a reason, never as an exception. A
     * {@link StorageException} from the one authenticated call this makes (choosing
     * a key to probe) is caught internally for the same reason; nothing here is expected to throw
     * for an ordinary connection.
     *
     * The REST endpoint's form: the caller carries no restriction beyond the connection's own
     * {@code bucketPath}, so this is {@link #checkExposure(S3ConnectionEntity, String, Grant)} with
     * {@link Grant#UNRESTRICTED}.
     */
    public BucketExposureDto checkExposure(S3ConnectionEntity connection, String bucket) {
        return checkExposure(connection, bucket, Grant.UNRESTRICTED);
    }

    /**
     * The same check, with the probed key additionally held inside {@code grant} — the MCP
     * token's own scope, which may name a narrower prefix than the connection does. Only key
     * selection reads it: the two probes themselves are unsigned and ask about the bucket, but the
     * key the objects probe asks about is reported back as {@code probedKey}, and a token granted
     * {@code b1/team/} must not be told the name of a key outside {@code team/}.
     *
     * The one thing this does throw for is a connection that is not S3 at all: it has no bucket
     * to probe, so that is a refused request rather than a reading, and it gets {@link
     * ConnectorGuard}'s 400 naming the connector, the answer every other bucket operation gives.
     */
    public BucketExposureDto checkExposure(S3ConnectionEntity connection, String bucket, Grant grant) {
        // First, before the bucket-name guard: otherwise a Drive or GitHub row reaches
        // ConnectionSecrets' own requireS3 inside probeBaseUrl, whose catch folds it into an
        // "unaddressable" reading that says nothing about why.
        ConnectorGuard.requireS3(connection);
        String checkedAt = clock.instant().toString();

        // Before anything else reads the bucket name, and before it ever reaches a host:
        // probeUrl's AWS branch interpolates it straight into
        // "https://%s.s3.%s.amazonaws.com".formatted(bucket, ...) with no escaping, so an
        // unvalidated value like "evil.example/" would dial evil.example.
        // This is the only guard standing between a caller-supplied bucket name and that host
        // interpolation — B3's endpoint passes @RequestParam String bucket straight through — so
        // it has to run before probeRegion too, not only before probeUrl. Mirrors the frontend's
        // PLAIN_BUCKET (exposure-probe-url.ts) exactly, for the identical reason.
        if (!isPlainBucket(bucket)) {
            return unaddressable(bucket, checkedAt);
        }

        // One call, and it hands back a URL rather than a region: the region is an AWS SDK type,
        // and only service/storage/ and S3ClientProvider may name one (McpSdkSeamTest). Empty is
        // every "cannot address this bucket" case at once — an unconfirmed region, a malformed
        // endpoint, and anything resolveRegion throws instead of answering — all of which this
        // check reports as unaddressable rather than propagating. See probeBaseUrl's javadoc.
        Optional<URI> resolved;
        try {
            resolved = clientProvider.probeBaseUrl(connection, bucket);
        } catch (RuntimeException unresolvable) {
            // probeBaseUrl folds the throwing cases into empty itself, so this is belt and braces
            // — but this method's contract is that a probe outcome never arrives as an exception,
            // and that must not rest on a collaborator's promise.
            return unaddressable(bucket, checkedAt);
        }
        if (resolved.isEmpty()) {
            return unaddressable(bucket, checkedAt);
        }
        URI base = resolved.get();
        if (!isProbeable(base)) {
            return unaddressable(bucket, checkedAt);
        }

        // Started before the authenticated key-selection call below, not after it. Nothing orders
        // these three: the probed key comes from selectProbeKey's own listing, never from this
        // anonymous one, so the only reason to wait would be a dependency that does not exist.
        // Begun here, the listing probe overlaps both the key selection and the object probe, and
        // a bucket that is timing out costs one wait of PROBE_TIMEOUT rather than two back to
        // back. Both branches below join it, so it is never abandoned mid-flight.
        CompletableFuture<ProbeAnswer> listingProbe =
                CompletableFuture.supplyAsync(() -> probeClient.get(listingProbeUrl(base), Map.of()), probes);

        ProbedKey probed = selectProbeKey(connection, bucket, grant);
        if (probed == null) {
            return toDto(bucket, listingVerdict(listingProbe.join()), Reading.unknown("empty"), null, checkedAt);
        }
        ProbeAnswer objectAnswer = probeClient.get(objectProbeUrl(base, probed.key()), Map.of("Range", "bytes=0-0"));
        Reading listing = listingVerdict(listingProbe.join());
        Reading objects = objectVerdict(objectAnswer, probed);
        return toDto(bucket, listing, objects, probed.key(), checkedAt);
    }

    /**
     * The check's one authenticated request: up to {@link #KEY_SELECTION_PAGE_SIZE} keys, for a
     * real object to ask the objects reading about. A failure here — most commonly {@code
     * AccessDenied} on a least-privilege connection — is not itself an exposure reading: it
     * leaves the objects reading {@code unknown}/{@code empty} and lets the listing probe answer
     * for itself.
     *
     * The gateway comes from {@link S3ClientProvider#getStorageGateway(ConnectionAccess, Grant,
     * String)}, the one every other MCP tool reaches storage through, as the owner: this service's
     * callers have already resolved ownership themselves and must not go through share resolution.
     * It is narrowed to the connection's own {@code bucketPath} composed with {@code grant},
     * narrowest prefix winning, and wraps a {@code ScopedStorageGateway} whenever either
     * restricts anything; for an owner with {@link Grant#UNRESTRICTED} it is the same
     * connection-scoped gateway as before. That wrapper refuses a listing whose requested prefix
     * sits above its own scope — so the composed prefix has to be passed here explicitly too, the
     * same value the wrapper itself scopes to, mirroring the frontend's {@code
     * S3LocalService.selectProbeKey} passing {@code scopeRoot(storageDescriptor)}. Passing an
     * empty/root prefix here regardless of the scope (as this method once did) made that refusal
     * permanent for every prefix-scoped connection. A grant naming several buckets makes {@link
     * Grant#bucketPath()} empty outright; one naming several prefixes within a single bucket
     * still answers that one bucket, but collapses the prefix to {@code ""} rather than picking
     * one of them. Either way the listing asks from the bucket root and the wrapper decides: it
     * serves a bucket the grant covers whole and refuses one it covers only in part (or nested
     * prefixes where none of them is the bucket root), which reads {@code empty} — never a key
     * outside the grant.
     * {@link ScopeDeniedException} stays caught alongside {@link StorageException} for exactly
     * that fold, and for a gateway that refuses this call for some other reason.
     */
    private ProbedKey selectProbeKey(S3ConnectionEntity connection, String bucket, Grant grant) {
        try {
            ConnectionAccess access = ConnectionAccess.asOwner(connection);
            StorageGateway gateway = clientProvider.getStorageGateway(access, grant, bucket);
            // bucketPath() already renders through normalized(), which applies toFolderPrefix -
            // parse(...).prefix() reads that back as-is, with no second canonical() pass needed.
            String scopePrefix = access.effectiveGrant(grant)
                    .bucketPath()
                    .map(BucketPath::parse)
                    .map(BucketPath::prefix)
                    .orElse("");
            ObjectPage page = gateway.listPage(bucket, scopePrefix, null, KEY_SELECTION_PAGE_SIZE, null);
            return preferredProbableKey(page.objects());
        } catch (StorageException | ScopeDeniedException deniedOrUnreachable) {
            return null;
        }
    }

    /**
     * The best key in {@code objects} worth asking a stranger about, with the size (and, when
     * the listing carried one, the ETag) it recorded for that key — corroboration needs both, see
     * {@link #corroborates}. {@code null} when none qualify, which reports {@code empty} on the
     * objects reading — a deliberately conservative gap when every one of the (at most {@link
     * #KEY_SELECTION_PAGE_SIZE}) keys returned happens to be a folder marker.
     *
     * Preferred among the qualifying keys: one with a positive size. A zero-byte object that is
     * not itself a folder marker — a stray {@code .keep}, a placeholder some other tool wrote —
     * proves nothing on a {@code 200}: an empty representation answers {@code 416 Range Not
     * Satisfiable} to {@code Range: bytes=0-0}, which {@link #objectVerdict} reads as {@code
     * unknown}/{@code status}. Picked first regardless of size, such a key would silently hide a
     * bucket that is not listable but does serve its real objects — exactly the case these two
     * probes exist to catch. The first qualifying key is still used when every one of them is
     * zero-byte, because giving up the check entirely costs more than trying — but it is not
     * expected to corroborate. A {@code 200} never does here: with no ETag recorded for the key
     * (see below), {@link #corroborates} needs a {@code Content-Range}, and a {@code 200} never
     * carries one. A compliant server answers {@code 416} rather than {@code 200}/{@code 206} to
     * this exact request, so against a real bucket this fallback reads {@code unknown}, never
     * {@code public}. Only a server that answers {@code 206} anyway, with a {@code Content-Range}
     * still naming a total of zero, corroborates here — by size, since {@code 0 == 0} — and {@code
     * BucketExposureServiceTest} synthesises exactly that answer, since nothing this check
     * controls can produce it against a compliant bucket.
     *
     * {@link S3ObjectBrief} — {@link StorageGateway#listPage}'s own element type — carries no
     * ETag ({@code V2StorageGateway.listPage} maps only bucket/key/size/lastModified from the
     * SDK's {@code S3Object}), so {@code etag} is always {@code null} here in production; the
     * ETag branch of {@link #corroborates} still exists and is exercised directly by the test, so
     * the verdict mapping itself stays identical to the frontend's table it is asserted against.
     */
    private static ProbedKey preferredProbableKey(List<S3ObjectBrief> objects) {
        ProbedKey fallback = null;
        for (S3ObjectBrief candidate : objects) {
            if (!isProbableKey(candidate.getKey())) {
                continue;
            }
            ProbedKey probed = new ProbedKey(candidate.getKey(), candidate.getSize(), null);
            if (candidate.getSize() != null && candidate.getSize() > 0) {
                return probed;
            }
            if (fallback == null) {
                fallback = probed;
            }
        }
        return fallback;
    }

    /**
     * Mirrors the frontend's {@code isProbableKey} (s3-local.service.ts). A folder marker — a
     * zero-byte object whose key ends {@code /} — says less about readability than a real
     * object's does. A key carrying a {@code .}/{@code ..} path segment is skipped outright: URL
     * normalisation would resolve it away on the way to the wire, so the probe would silently ask
     * about a different object than the one reported as {@code probedKey} — corroboration still
     * blocks a false {@code public}, but a confident {@code private} naming the wrong key would
     * be a lie on screen. Skipping can only cost the bucket an {@code empty} reading.
     * Package-private: the test asserts this directly, and end-to-end via {@link #checkExposure}.
     */
    static boolean isProbableKey(String key) {
        if (key == null || key.isEmpty() || key.endsWith("/")) {
            return false;
        }
        for (String segment : key.split("/")) {
            if (segment.equals(".") || segment.equals("..")) {
                return false;
            }
        }
        return true;
    }

    /** {@code bucket?list-type=2&max-keys=1} — can a stranger enumerate the bucket? */
    private static URI listingProbeUrl(URI base) {
        return URI.create(base + "?list-type=2&max-keys=1");
    }

    /** {@code bucket/<key>} — can a stranger read this one object? */
    private static URI objectProbeUrl(URI base, String key) {
        return URI.create(base + "/" + encodeKeyPath(key));
    }

    /**
     * Percent-encoded per path segment — never the raw key, and never a single whole-string
     * encode, which would also escape the {@code /} separators. Mirrors the frontend's {@code
     * encodeKeyPath} (exposure-probe-url.ts): a {@code #}, {@code ?}, space or {@code +} left
     * unescaped in a key would otherwise truncate or reshape the URL into a probe of the bucket
     * root. Not {@code UriUtils.encodePath}: RFC 3986 lets {@code +}, {@code ;}, {@code =},
     * {@code &}, {@code :} and {@code @} stand bare in a path, and it leaves them so, where the
     * frontend's {@code encodeURIComponent} escapes them — and S3 is known to read a bare {@code
     * +} in a path as a space, which would probe a different key than the one reported.
     * Package-private: {@code BucketExposureServiceTest} asserts this directly.
     */
    static String encodeKeyPath(String key) {
        return Arrays.stream(key.split("/", -1))
                .map(segment ->
                        URLEncoder.encode(segment, StandardCharsets.UTF_8).replace("+", "%20"))
                .collect(Collectors.joining("/"));
    }

    /**
     * A scheme this check is willing to ask, AND a host to ask it of.
     *
     * The host half is not belt and braces. {@code java.net.URI} accepts an authority-less
     * {@code https:/bucket} — which is what {@code probeUrl}'s custom-endpoint branch builds from
     * a stored endpoint like {@code https:/foo}, a plausible typo for {@code https://foo} — and
     * its scheme really is https, so a scheme-only guard passes it through. {@code
     * HttpRequest.newBuilder} then throws {@link IllegalArgumentException} for the undefined
     * host, and an exception building the request — so it would escape {@code
     * checkExposure} altogether and surface as a 500 from the REST endpoint and a generic error
     * from the MCP tool, where this method's contract promises a reading.
     *
     * Refused here rather than caught there on purpose: this is "cannot address this bucket",
     * which reads {@code unaddressable}. Catching it at the socket would read {@code network},
     * which claims we tried.
     */
    private static boolean isProbeable(URI uri) {
        boolean scheme = "http".equalsIgnoreCase(uri.getScheme()) || "https".equalsIgnoreCase(uri.getScheme());
        return scheme && uri.getHost() != null && !uri.getHost().isBlank();
    }

    /** Both readings share everything except what makes a {@code 200} proof — see {@link
     *  #listingVerdict}/{@link #objectVerdict}. Mirrors the frontend's {@code refusalOrStatus}. */
    static Reading refusalOrStatus(ProbeAnswer answer) {
        if (answer.status() == 401 || answer.status() == 403) {
            return Reading.of(PRIVATE);
        }
        if (answer.status() == 0) {
            // A backend HTTP client can always tell a timeout from a connection failure — unlike
            // a browser's fetch, which collapses every rejection but a timeout into one
            // indistinguishable TypeError (see AnonymousProbe's extension concrete in the web app).
            return Reading.unknown(answer.failure() == ProbeFailure.TIMEOUT ? "timeout" : "network");
        }
        return Reading.unknown("status");
    }

    /** Package-private: {@code BucketExposureServiceTest} asserts this directly against the same
     *  cases {@code bucket-exposure.spec.ts} does, so the two mappings cannot silently drift. */
    static Reading listingVerdict(ProbeAnswer answer) {
        if (answer.status() == 200) {
            String contentType =
                    answer.contentType() == null ? "" : answer.contentType().toLowerCase(Locale.ROOT);
            return contentType.contains("xml") ? Reading.of(PUBLIC) : Reading.unknown("inconclusive");
        }
        return refusalOrStatus(answer);
    }

    /** Package-private: see {@link #listingVerdict}. */
    static Reading objectVerdict(ProbeAnswer answer, ProbedKey probed) {
        if (answer.status() == 200 || answer.status() == 206) {
            return corroborates(answer, probed) ? Reading.of(PUBLIC) : Reading.unknown("inconclusive");
        }
        return refusalOrStatus(answer);
    }

    /**
     * A {@code 200}/{@code 206} is proof of {@code public} only once it matches what the
     * authenticated key-selection listing already recorded for the probed key: a matching {@code
     * ETag}, or a {@code Content-Range} whose total names the recorded size. Mirrors the
     * frontend's {@code corroborates}.
     */
    static boolean corroborates(ProbeAnswer answer, ProbedKey probed) {
        if (answer.etag() != null && probed.etag() != null && sameEtag(answer.etag(), probed.etag())) {
            return true;
        }
        Long total = sizeFromContentRange(answer.contentRange());
        return total != null && probed.size() != null && total.equals(probed.size());
    }

    private static final Pattern WEAK_ETAG_PREFIX = Pattern.compile("^W/", Pattern.CASE_INSENSITIVE);

    /** {@code W/"abc"} and {@code "abc"} are the same object; a proxy may add or drop the weak
     *  marker. Mirrors the frontend's {@code sameEtag} exactly, which is why this is not {@code
     *  MultipartETag.normalise}: that one strips only an uppercase {@code W/} and trims inside the
     *  quotes, so {@code w/"abc"} and {@code W/ "abc"} would read differently here than there. */
    private static boolean sameEtag(String a, String b) {
        String bareA = bareEtag(a);
        String bareB = bareEtag(b);
        return !bareA.isEmpty() && bareA.equals(bareB);
    }

    private static String bareEtag(String raw) {
        return WEAK_ETAG_PREFIX.matcher(raw.trim()).replaceFirst("").replace("\"", "");
    }

    /** Bounded to 19 digits — {@code Long.MAX_VALUE}'s own width — so a pathologically long
     *  digit run from the probed host cannot even match, rather than reaching the parse below. */
    private static final Pattern CONTENT_RANGE_TOTAL = Pattern.compile("/(\\d{1,19})\\s*$");

    /**
     * {@code bytes 0-0/12345} — the total after the slash is the object's size. Mirrors the
     * frontend's {@code sizeFromContentRange}, whose {@code Number()} silently saturates to
     * {@code Infinity} on an overlong digit run and so never corroborates; {@code Long.valueOf}
     * has no such saturating behaviour, so a 19-digit run that still exceeds {@code
     * Long.MAX_VALUE} is caught here and read the same way — {@code null}, never a thrown {@code
     * NumberFormatException} — rather than letting a malicious or malformed {@code Content-Range}
     * crash the check instead of reading {@code inconclusive}.
     */
    private static Long sizeFromContentRange(String range) {
        if (range == null) {
            return null;
        }
        Matcher matcher = CONTENT_RANGE_TOTAL.matcher(range);
        if (!matcher.find()) {
            return null;
        }
        try {
            return Long.valueOf(matcher.group(1));
        } catch (NumberFormatException tooLarge) {
            return null;
        }
    }

    private static BucketExposureDto toDto(
            String bucket, Reading listing, Reading objects, String probedKey, String checkedAt) {
        return new BucketExposureDto(
                bucket, listing.verdict(), objects.verdict(), listing.reason(), objects.reason(), probedKey, checkedAt);
    }

    private static BucketExposureDto unaddressable(String bucket, String checkedAt) {
        Reading reading = Reading.unknown("unaddressable");
        return toDto(bucket, reading, reading, null, checkedAt);
    }

    /** A verdict for one reading, mirroring {@code Reading} in the web app's {@code
     *  bucket-exposure.ts} — {@code reason} is null exactly when {@code verdict} is not {@link
     *  #UNKNOWN}. Package-private so the test can assert on it directly. */
    record Reading(String verdict, String reason) {
        static Reading of(String verdict) {
            return new Reading(verdict, null);
        }

        static Reading unknown(String reason) {
            return new Reading(UNKNOWN, reason);
        }
    }

    /**
     * A key worth asking a stranger about, with what the account's own authenticated listing
     * already recorded for it. Mirrors the frontend's {@code ProbedKey} (bucket-exposure.ts);
     * {@code etag} is always {@code null} on the production path here — see {@link
     * #preferredProbableKey}. Package-private so the test can build one without going through a
     * listing.
     */
    record ProbedKey(String key, Long size, String etag) {}

    /** What the probe answered, or how it failed to. {@code status} is {@code 0} exactly when
     *  {@code failure} is set — nothing came back to read a status or headers from. Mirrors the
     *  frontend's {@code ProbeAnswer} (anonymous-probe.ts). Package-private so the test can build
     *  one directly and fake {@link AnonymousProbeClient} with it. */
    record ProbeAnswer(int status, String etag, String contentRange, String contentType, ProbeFailure failure) {

        static ProbeAnswer of(int status, String etag, String contentRange, String contentType) {
            return new ProbeAnswer(status, etag, contentRange, contentType, null);
        }

        static ProbeAnswer failed(ProbeFailure failure) {
            return new ProbeAnswer(0, null, null, null, failure);
        }
    }

    /** Why {@link ProbeAnswer#status()} is {@code 0}. A backend HTTP client can always tell these
     *  apart, unlike a browser's {@code fetch} (see {@link #refusalOrStatus}). */
    enum ProbeFailure {
        TIMEOUT,
        NETWORK
    }

    /**
     * The one unsigned request this service ever makes, narrowed to what the verdict table needs
     * — status and three headers, body always discarded. This is the seam
     * {@code BucketExposureServiceTest} fakes directly: this project carries no WireMock or
     * MockWebServer ({@code build.gradle}), so there is no other way to exercise the verdict
     * table at this tier.
     */
    interface AnonymousProbeClient {

        /**
         * GETs {@code url} with the given extra headers, no credentials of any kind added, no
         * redirect ever followed, and no body ever read. Resolves for every outcome — including
         * one that did not complete, via {@link ProbeAnswer#failure()} — never throws, so a
         * caller can never mistake an unchecked exception for a private bucket.
         */
        ProbeAnswer get(URI url, Map<String, String> headers);
    }

    /** The production seam: {@link GuardedHttp.AnonymousGet}, which connects only to addresses
     *  {@link StorageEndpointPolicy} allows, follows no redirect and reads no body. */
    static final class HttpAnonymousProbeClient implements AnonymousProbeClient, AutoCloseable {

        private final GuardedHttp.AnonymousGet http;

        HttpAnonymousProbeClient(StorageEndpointPolicy policy, Duration timeout) {
            this.http = new GuardedHttp.AnonymousGet(policy, timeout);
        }

        @Override
        public ProbeAnswer get(URI url, Map<String, String> headers) {
            try {
                GuardedHttp.AnonymousGet.Answer answer =
                        http.get(url, headers, "ETag", "Content-Range", "Content-Type");
                return ProbeAnswer.of(
                        answer.status(),
                        answer.headers().get("ETag"),
                        answer.headers().get("Content-Range"),
                        answer.headers().get("Content-Type"));
            } catch (SocketTimeoutException timedOut) {
                return ProbeAnswer.failed(ProbeFailure.TIMEOUT);
            } catch (IOException networkFailure) {
                return ProbeAnswer.failed(ProbeFailure.NETWORK);
            }
        }

        @Override
        public void close() {
            http.close();
        }
    }
}
