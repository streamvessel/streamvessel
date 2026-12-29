package com.streamvessel.be.service;

import com.streamvessel.be.provider.federation.FederatedKeysUnavailableException;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.ClientLeaser;
import com.streamvessel.be.service.storage.EndpointRegions;
import com.streamvessel.be.service.storage.Endpoints;
import com.streamvessel.be.service.storage.FileOperation;
import com.streamvessel.be.service.storage.GuardedHttp;
import com.streamvessel.be.service.storage.LeasedClient;
import com.streamvessel.be.service.storage.PlainRegion;
import com.streamvessel.be.service.storage.ProviderCapabilities;
import com.streamvessel.be.service.storage.RegionCorrectingS3Client;
import com.streamvessel.be.service.storage.RegionHints;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.UserKeySigning;
import com.streamvessel.be.service.storage.V2StorageGateway;
import com.streamvessel.be.service.storage.azure.AzureAccount;
import com.streamvessel.be.service.storage.azure.AzureBlobClient;
import com.streamvessel.be.service.storage.azure.AzureRelayLinks;
import com.streamvessel.be.service.storage.azure.AzureStorageGateway;
import com.streamvessel.be.util.BucketPath;
import jakarta.annotation.PreDestroy;
import java.net.URI;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.jspecify.annotations.Nullable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.AwsCredentials;
import software.amazon.awssdk.auth.credentials.AwsCredentialsProvider;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.checksums.RequestChecksumCalculation;
import software.amazon.awssdk.core.checksums.ResponseChecksumValidation;
import software.amazon.awssdk.core.client.config.ClientOverrideConfiguration;
import software.amazon.awssdk.core.exception.SdkException;
import software.amazon.awssdk.http.SdkHttpClient;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.S3Configuration;
import software.amazon.awssdk.services.s3.model.S3Exception;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

/**
 * Factory for {@link StorageGateway}, backed by AWS SDK v2. Together with {@link V2StorageGateway}
 * this is the only storage code that touches the SDK.
 *
 * A custom S3-compatible endpoint is addressed path-style, real AWS virtual-hosted. A client call
 * follows a bucket's region redirect, but a browser following a presigned URL cannot, so on AWS a
 * presigner is made for each bucket's own region.
 *
 * Clients are cached by {@link ClientKey} and leased for each call, so an evicted one is never
 * closed under a call in flight. A connection's scope is applied per call and never cached. See
 * {@code docs/design-notes/secrets-and-storage.md}.
 *
 * Every client carries {@link ClientTimeouts}, {@link ClientTimeouts#API} unless the caller passes
 * its own, as the transfer worker does.
 */
@Service
public class S3ClientProvider {

    public static final Region DEFAULT_REGION = Region.US_EAST_1;

    /**
     * How long one SDK call may block before it fails.
     *
     * @param apiCallTimeout the whole call, retries included; must be the larger of the two, or a
     *     retry has no time to help
     * @param apiCallAttemptTimeout one HTTP attempt
     */
    public record ClientTimeouts(Duration apiCallTimeout, Duration apiCallAttemptTimeout) {

        /**
         * For every call REST and MCP make that is not named on {@link #API_LONG_RUNNING_CALL}.
         * None of them moves bulk bytes, so a hung one should fail fast.
         */
        public static final ClientTimeouts API = new ClientTimeouts(Duration.ofSeconds(60), Duration.ofSeconds(30));

        /**
         * Set per request on the calls that move bytes or make the provider work: {@code
         * copyObject}, {@code replaceObjectMetadata}, {@code completeMultipartUpload}, {@code
         * putObject} and {@code uploadPartCopy}. A 5 GiB copy or a 10,000-part completion takes
         * longer than {@link #API} allows with nothing wrong. Never set on the transfer worker's
         * gateway: a stalled write there would outlive the worker's heartbeat.
         */
        public static final ClientTimeouts API_LONG_RUNNING_CALL =
                new ClientTimeouts(Duration.ofMinutes(10), Duration.ofMinutes(5));
    }

    // s3.<region>.amazonaws.com / s3-<region>.amazonaws.com / s3.dualstack.<region>.amazonaws.com
    private static final Pattern AWS_REGION = Pattern.compile(
            "s3[.-](?:dualstack\\.)?([a-z]{2}-[a-z]+-\\d+)\\.amazonaws\\.com", Pattern.CASE_INSENSITIVE);

    /** The AWS hosts that name no region and are signed for us-east-1: the global endpoint, its
     *  {@code s3-external-1} alias, and either of them virtual-hosted under a bucket. */
    private static final Pattern AWS_US_EAST_1_HOST = Pattern.compile("(?:^|\\.)s3(?:-external-1)?\\.amazonaws\\.com$");

    private static final Set<String> AWS_REGIONS = Region.regions().stream()
            .filter(region -> !region.isGlobalRegion())
            .map(Region::id)
            .collect(Collectors.toUnmodifiableSet());

    private static final Set<String> COMMERCIAL_AWS_REGIONS = Region.regions().stream()
            .filter(region -> !region.isGlobalRegion())
            .filter(region -> region.metadata() != null
                    && "aws".equals(region.metadata().partition().id()))
            .map(Region::id)
            .collect(Collectors.toUnmodifiableSet());

    /**
     * Each entry holds a connection pool and a thread pool, so this is sized to what one process
     * uses at once, not to how many connections users have. A worker needs two per running job.
     */
    private static final int MAX_CACHED_CLIENTS = 32;

    /** A relayed transfer holds one for as long as the browser takes, so many more than calls need. */
    private static final int MAX_AZURE_CONNECTIONS = 500;

    /**
     * Everything that makes two clients different. Leaving something out would let one connection
     * use another's credentials.
     *
     * @param keys where the client's signing keys come from
     * @param homeRegion the region the connection chose; always null on a custom endpoint
     */
    private record ClientKey(KeySource keys, String serviceEndpoint, ClientTimeouts timeouts, String homeRegion) {}

    /**
     * Where a connection's signing keys come from: the stored key pair, a role it assumes, or a
     * trade for one user's keys. A source is part of the client cache key, so two equal sources
     * share one client and its keys: its fields must say exactly whose keys they are. Its
     * {@code toString()} must not print a secret.
     */
    public interface KeySource {

        /**
         * The keys one client bundle signs with; the bundle closes them when it is evicted. Keys
         * that expire renew themselves (see {@link RenewingSession}), and {@code linkProvider}
         * waits for a due renewal, since a link is capped at the keys' remaining life.
         *
         * @param signingRegion the region the storage client signs for
         * @param storageEndpoint the connection's endpoint off AWS; null on AWS
         */
        ConnectionCredentials open(Region signingRegion, ClientTimeouts timeouts, String storageEndpoint);
    }

    /**
     * A federated connection's client, shared by every user of its endpoint. It signs with no keys
     * of its own: each gateway signs each request with its user's keys (see {@link FederatedKeySource}),
     * so a request that skipped them fails rather than going out as somebody else. Reaches the
     * provider's own hosts ({@code provider.storage-hosts}) on any address.
     */
    record UserKeysPerRequest() implements KeySource {

        static final UserKeysPerRequest INSTANCE = new UserKeysPerRequest();

        @Override
        public ConnectionCredentials open(Region signingRegion, ClientTimeouts timeouts, String storageEndpoint) {
            AwsCredentialsProvider none = () -> {
                throw new IllegalStateException("A federated connection's client signs only with a user's keys");
            };
            return new ConnectionCredentials(none, () -> {});
        }
    }

    /**
     * One user's keys for a federated connection, and how to drop them once the storage calls them
     * expired.
     */
    record UserKeys(ConnectionCredentials keys, Consumer<AwsCredentials> dropRefused) {}

    /** Signs with the key pair saved on the connection. */
    record StoredKeyPair(String accessKey, String secretKey) implements KeySource {

        @Override
        public ConnectionCredentials open(Region signingRegion, ClientTimeouts timeouts, String storageEndpoint) {
            return ConnectionCredentials.of(AwsBasicCredentials.create(accessKey, secretKey));
        }

        // The generated toString() would print the secret key into any log line.
        @Override
        public String toString() {
            return "StoredKeyPair[accessKey=%s, secretKey=REDACTED]".formatted(accessKey);
        }
    }

    /**
     * Signing credentials, and whatever closes with them (a role session's STS client).
     * {@code linkProvider} signs presigned links, which are capped at the session's remaining life,
     * so it waits for a renewal that {@code provider} leaves to the background.
     */
    public record ConnectionCredentials(
            AwsCredentialsProvider provider, AwsCredentialsProvider linkProvider, Runnable onClose)
            implements AutoCloseable {

        public ConnectionCredentials(AwsCredentialsProvider provider, Runnable onClose) {
            this(provider, provider, onClose);
        }

        public static ConnectionCredentials of(AwsBasicCredentials keyPair) {
            return new ConnectionCredentials(StaticCredentialsProvider.create(keyPair), () -> {});
        }

        @Override
        public void close() {
            onClose.run();
        }
    }

    /** The native resources one {@link ClientKey} owns. */
    record ClientBundle(S3Client client, PresignerSource presigners, ConnectionCredentials credentials)
            implements AutoCloseable {
        @Override
        public void close() {
            try {
                presigners.close();
            } finally {
                try {
                    client.close();
                } finally {
                    credentials.close();
                }
            }
        }
    }

    /** Closeable, so evicting a {@link ClientBundle} closes its presigners too. */
    interface PresignerSource extends Function<String, S3Presigner>, AutoCloseable {
        @Override
        void close();
    }

    /**
     * Presigners by region, closed together. A cached one is handed out without the lock; one is
     * built under it, serialized against {@link #close}, so none is left registered but unclosed.
     */
    static final class RegionPresigners implements AutoCloseable {
        private final Map<String, S3Presigner> byRegion = new ConcurrentHashMap<>();
        private final Object closeLock = new Object();
        private boolean closed;

        S3Presigner get(String region, Function<String, S3Presigner> build) {
            S3Presigner cached = byRegion.get(region);
            if (cached != null) {
                return cached;
            }
            synchronized (closeLock) {
                S3Presigner presigner = byRegion.computeIfAbsent(region, build);
                if (closed) {
                    presigner.close();
                }
                return presigner;
            }
        }

        @Override
        public void close() {
            synchronized (closeLock) {
                closed = true;
                byRegion.values().forEach(S3Presigner::close);
            }
        }
    }

    private final ConnectionSecrets connectionSecrets;
    private final StorageEndpointPolicy endpointPolicy;
    /** Null where a test builds the provider by hand: every gateway then keeps its hints in memory. */
    private final ConnectionRegionHints connectionRegionHints;

    private final RoleSessionOpener roleSessionOpener;
    /** Null without the Enterprise features, and where a test builds the provider by hand: no keys then. */
    private final @Nullable FederatedKeySource federatedKeys;
    /** The clock session keys renew by, so a link's cap is read on the same one. */
    private final Clock clock;

    /** Null where a test builds the provider by hand: no link then leads to this server. */
    private final AzureRelayLinks azureRelayLinks;

    private final SdkHttpClient azureHttp;

    /** A pool of its own, so slow relayed transfers cannot take the connections the app's calls need. */
    private final SdkHttpClient azureRelayHttp;

    private final BoundedCloseableCache<ClientKey, ClientBundle> clients =
            new BoundedCloseableCache<>(MAX_CACHED_CLIENTS);

    @Autowired
    public S3ClientProvider(
            ConnectionSecrets connectionSecrets,
            StorageEndpointPolicy endpointPolicy,
            ConnectionRegionHints connectionRegionHints,
            RoleSessionOpener roleSessionOpener,
            @Nullable FederatedKeySource federatedKeys,
            AzureRelayLinks azureRelayLinks,
            Clock clock) {
        this.azureRelayLinks = azureRelayLinks;
        this.azureHttp = azurePool(endpointPolicy);
        this.azureRelayHttp = azurePool(endpointPolicy);
        this.connectionSecrets = connectionSecrets;
        this.endpointPolicy = endpointPolicy;
        this.connectionRegionHints = connectionRegionHints;
        this.roleSessionOpener = roleSessionOpener;
        this.federatedKeys = federatedKeys;
        this.clock = clock;
    }

    public S3ClientProvider(
            ConnectionSecrets connectionSecrets,
            StorageEndpointPolicy endpointPolicy,
            ConnectionRegionHints connectionRegionHints,
            RoleSessionOpener roleSessionOpener,
            @Nullable FederatedKeySource federatedKeys,
            Clock clock) {
        this(connectionSecrets, endpointPolicy, connectionRegionHints, roleSessionOpener, federatedKeys, null, clock);
    }

    public S3ClientProvider(
            ConnectionSecrets connectionSecrets,
            StorageEndpointPolicy endpointPolicy,
            ConnectionRegionHints connectionRegionHints) {
        this(
                connectionSecrets,
                endpointPolicy,
                connectionRegionHints,
                new RoleSessionOpener(endpointPolicy),
                null,
                Clock.systemUTC());
    }

    public S3ClientProvider(ConnectionSecrets connectionSecrets, StorageEndpointPolicy endpointPolicy) {
        this(connectionSecrets, endpointPolicy, null);
    }

    /** Closes every cached client when the context closes. */
    @PreDestroy
    public void shutdown() {
        clients.close();
        azureHttp.close();
        azureRelayHttp.close();
    }

    /**
     * Gateway for a saved connection, narrowed to its {@code bucketPath} when it has one. The
     * narrowing is here because every gateway that serves a request is built here, so no handler
     * can skip it. Only {@code checkS3Connection} goes around it, since a scoped gateway would
     * refuse the probe that validates the scope.
     *
     * {@code bucket} is unused and kept for its callers.
     */
    public StorageGateway getStorageGateway(S3ConnectionEntity connection, String bucket) {
        return ownScope(connection, rawGateway(connection));
    }

    /**
     * With the caller's own timeouts on every call, {@link ClientTimeouts#API_LONG_RUNNING_CALL}
     * left out: how the transfer worker builds its gateway.
     */
    public StorageGateway getStorageGateway(S3ConnectionEntity connection, String bucket, ClientTimeouts timeouts) {
        return ownScope(connection, rawGateway(connection, timeouts));
    }

    /** {@code raw} narrowed to the connection's own scope, or {@code raw} itself when it has none. */
    private static StorageGateway ownScope(S3ConnectionEntity connection, StorageGateway raw) {
        Grant scope = Grant.ofConnectionScope(BucketPath.parse(connection.getBucketPath()));
        return scope.isUnrestricted() ? raw : new ScopedStorageGateway(raw, scope, ScopedStorageGateway.Caller.OWNER);
    }

    /**
     * With {@link ClientTimeouts#API}, and {@link ClientTimeouts#API_LONG_RUNNING_CALL} on the
     * calls it names.
     */
    private StorageGateway rawGateway(S3ConnectionEntity connection) {
        if (isAzure(connection)) {
            return azureGateway(connection);
        }
        return createGeneralGateway(
                keySourceOf(connection),
                connection.getServiceEndpoint(),
                connection.getRegion(),
                ClientTimeouts.API,
                ClientTimeouts.API_LONG_RUNNING_CALL,
                regionHintsOf(connection),
                userKeysOf(connection));
    }

    /** With the caller's own timeouts on every call. */
    private StorageGateway rawGateway(S3ConnectionEntity connection, ClientTimeouts timeouts) {
        if (isAzure(connection)) {
            // The Azure client makes one attempt per call, so the attempt's limit is the call's.
            Duration attempt = timeouts.apiCallAttemptTimeout();
            ClientTimeouts perCall = new ClientTimeouts(attempt, attempt);
            return azureGateway(accountOf(connection), connection.getId(), perCall, perCall);
        }
        return createGeneralGateway(
                keySourceOf(connection),
                connection.getServiceEndpoint(),
                connection.getRegion(),
                timeouts,
                null,
                regionHintsOf(connection),
                userKeysOf(connection));
    }

    private static boolean isAzure(S3ConnectionEntity connection) {
        return connection.getConnector() == Connector.AZURE;
    }

    private AzureAccount accountOf(S3ConnectionEntity connection) {
        return AzureAccount.of(
                connection.getAccessKey(), connection.getServiceEndpoint(), connectionSecrets.secretKeyOf(connection));
    }

    /** An Azure connection's {@link AzureAccount#tokenExpiry}; empty for any other. */
    public Optional<Instant> azureTokenExpiry(S3ConnectionEntity connection) {
        return isAzure(connection) ? accountOf(connection).tokenExpiry() : Optional.empty();
    }

    private static SdkHttpClient azurePool(StorageEndpointPolicy endpointPolicy) {
        return GuardedHttp.clientBuilder(endpointPolicy)
                .maxConnections(MAX_AZURE_CONNECTIONS)
                .socketTimeout(ClientTimeouts.API_LONG_RUNNING_CALL.apiCallAttemptTimeout())
                .build();
    }

    /** For relayed links only. Not narrowed to the connection's scope: the link was, when it was made. */
    public AzureBlobClient azureRelayClient(S3ConnectionEntity connection) {
        return new AzureBlobClient(
                accountOf(connection),
                azureRelayHttp,
                ClientTimeouts.API.apiCallTimeout(),
                ClientTimeouts.API_LONG_RUNNING_CALL.apiCallTimeout(),
                clock);
    }

    private AzureStorageGateway azureGateway(S3ConnectionEntity connection) {
        return azureGateway(
                accountOf(connection), connection.getId(), ClientTimeouts.API, ClientTimeouts.API_LONG_RUNNING_CALL);
    }

    /** For testing credentials that may not be saved, so it signs no relayed links. */
    public AzureStorageGateway azureGateway(AzureAccount account) {
        return azureGateway(account, null, ClientTimeouts.API, ClientTimeouts.API_LONG_RUNNING_CALL);
    }

    private AzureStorageGateway azureGateway(
            AzureAccount account, UUID connectionId, ClientTimeouts timeouts, ClientTimeouts longRunning) {
        AzureBlobClient client =
                new AzureBlobClient(account, azureHttp, timeouts.apiCallTimeout(), longRunning.apiCallTimeout(), clock);
        return new AzureStorageGateway(
                client,
                azureRelayLinks == null || connectionId == null
                        ? ticket -> {
                            throw new IllegalStateException("Only a saved connection has relayed links");
                        }
                        : azureRelayLinks.linksFor(connectionId, account));
    }

    /** The saved connection's own hints, so the server and the worker learn a region once between them. */
    private RegionHints regionHintsOf(S3ConnectionEntity connection) {
        return connectionRegionHints == null ? RegionHints.inMemory() : connectionRegionHints.of(connection);
    }

    /** Credentials for a non-S3 client (CloudWatch), leased from the connection's S3 client bundle. */
    public ConnectionCredentials credentialsFor(S3ConnectionEntity connection) {
        UserKeys userKeys = userKeysOf(connection);
        if (userKeys != null) {
            return userKeys.keys();
        }
        ClientKey key = new ClientKey(
                keySourceOf(connection),
                connection.getServiceEndpoint(),
                ClientTimeouts.API,
                awsHomeRegion(connection.getServiceEndpoint(), connection.getRegion()));
        BoundedCloseableCache<ClientKey, ClientBundle>.Lease lease = clients.acquire(key, this::buildClientBundle);
        return new ConnectionCredentials(lease.value().credentials().provider(), lease::release);
    }

    /** Where a saved connection's keys come from; see {@link #keySourceOf(String, String, AssumeRole, String, String)}. */
    private KeySource keySourceOf(S3ConnectionEntity connection) {
        if (connection.isFederated()) {
            ConnectorGuard.requireS3(connection);
            return UserKeysPerRequest.INSTANCE;
        }
        return keySourceOf(
                connection.getAccessKey(),
                connectionSecrets.secretKeyOf(connection),
                connection.isAssumeRole() ? AssumeRole.of(connection) : null,
                connection.getServiceEndpoint(),
                connection.getRegion());
    }

    /**
     * The keys each request on a federated connection signs with, its owner's alone; null for every
     * other connection, whose keys belong to its client.
     */
    private UserKeys userKeysOf(S3ConnectionEntity connection) {
        if (!connection.isFederated()) {
            return null;
        }
        if (federatedKeys == null) {
            throw new FederatedKeysUnavailableException(connection.getId());
        }
        return new UserKeys(
                federatedKeys.keysFor(connection), refused -> federatedKeys.dropRefused(connection, refused));
    }

    /**
     * The one place a connection's kind picks its {@link KeySource}, saved or not: a connection
     * that signs some other way adds its branch here. Off AWS, a role's STS signs for the region
     * the connection chose; on AWS, for the storage's.
     *
     * @param role the role the key pair assumes, or null to sign with the key pair itself
     */
    private KeySource keySourceOf(
            String accessKey, String secretKey, AssumeRole role, String serviceEndpoint, String chosenRegion) {
        if (role == null) {
            return new StoredKeyPair(accessKey, secretKey);
        }
        return roleSessionOpener.keysFor(
                accessKey, secretKey, role, isAwsEndpoint(serviceEndpoint) ? null : chosenRegion);
    }

    /**
     * The gateway one caller may drive on one connection: the connection's own scope, plus
     * whatever else restricts this caller. REST passes {@link Grant#UNRESTRICTED} as {@code extra};
     * MCP passes the token's scope.
     *
     * Decide from the caller and from {@code extra}, never from the composed grant — see the MCP
     * design note. One decorator: the composed grant already contains the connection's own scope.
     */
    public StorageGateway getStorageGateway(ConnectionAccess access, Grant extra, String bucket) {
        return getStorageGateway(access, extra, FileOperation.all(), bucket);
    }

    /**
     * As above, for a caller that may do only {@code operations} anywhere — an MCP token's file
     * permissions. Wrapped whenever it lacks one, an owner's whole-account token included, since
     * only the decorator refuses an operation.
     */
    public StorageGateway getStorageGateway(
            ConnectionAccess access, Grant extra, Set<FileOperation> operations, String bucket) {
        if (access.owner() && extra.isUnrestricted() && operations.containsAll(FileOperation.all())) {
            return getStorageGateway(access.connection(), bucket);
        }
        return new ScopedStorageGateway(
                rawGateway(access.connection()),
                access.effectiveGrant(extra),
                operations,
                access.owner() ? ScopedStorageGateway.Caller.OWNER : ScopedStorageGateway.Caller.SHARE_RECIPIENT);
    }

    /**
     * The gateway a public link's visitor reads through: the connection's own scope narrowed by
     * {@code linkGrant}, read with the owner's credentials but with the owner's account masked in
     * every provider refusal. Always the decorator, even for a whole-connection grant, since the
     * masking is what makes it a visitor's view.
     */
    public StorageGateway getVisitorGateway(S3ConnectionEntity connection, Grant linkGrant) {
        return new ScopedStorageGateway(
                rawGateway(connection),
                ConnectionAccess.asOwner(connection).effectiveGrant(linkGrant),
                ScopedStorageGateway.Caller.PUBLIC_LINK_VISITOR);
    }

    /**
     * Where an anonymous request for {@code bucket} should be sent, or empty when there is nowhere
     * safe to send it: an unconfirmed region, a malformed or refused endpoint, or a lookup that
     * failed. The region stays inside this class, so callers need not name the SDK.
     *
     * The caller must validate {@code bucket} first: it goes into a host name and a request.
     */
    public Optional<URI> probeBaseUrl(S3ConnectionEntity connection, String bucket) {
        Optional<Region> region;
        try {
            region = probeRegion(connection, bucket);
        } catch (RuntimeException unresolvable) {
            return Optional.empty();
        }
        if (region.isEmpty()) {
            return Optional.empty();
        }
        URI url;
        try {
            url = probeUrl(connection.getServiceEndpoint(), bucket, region.get());
        } catch (RuntimeException malformedEndpoint) {
            return Optional.empty();
        }
        // The probe client applies the policy too. Asking here makes a refused endpoint read as
        // unaddressable, not as a network failure.
        boolean custom = resolveTarget(connection.getServiceEndpoint()).customEndpoint();
        return custom && endpointPolicy.refusal(url).isPresent() ? Optional.empty() : Optional.of(url);
    }

    /**
     * Why a connection may not use this endpoint, or empty when it may. Judged on the URI {@link
     * #resolveTarget} builds, so the policy sees the host the client connects to. An AWS endpoint
     * needs no judging.
     */
    public Optional<String> endpointRefusal(String serviceEndpoint) {
        Target target;
        try {
            target = resolveTarget(serviceEndpoint);
        } catch (IllegalArgumentException malformed) {
            return Optional.of("The service endpoint is not a valid URL");
        }
        return target.customEndpoint() ? endpointPolicy.refusal(target.endpoint()) : Optional.empty();
    }

    /** Why the STS endpoint is refused, if it is: the STS client connects under the same policy. */
    public Optional<String> stsEndpointRefusal(String stsEndpoint) {
        try {
            return endpointPolicy
                    .refusal(Endpoints.toUri(stsEndpoint))
                    .map(reason -> "The STS endpoint must be a public http or https URL");
        } catch (IllegalArgumentException malformed) {
            return Optional.of("The STS endpoint is not a valid URL");
        }
    }

    /**
     * Whether this connection points at real AWS. Callers ask here instead of parsing the endpoint
     * themselves, so it is decided in one way.
     */
    public boolean isAwsConnection(S3ConnectionEntity connection) {
        return !isAzure(connection) && isAwsEndpoint(connection.getServiceEndpoint());
    }

    /** {@link #isAwsConnection} for an endpoint not yet saved, which may not even parse: that one is not AWS. */
    public boolean isAwsEndpoint(String serviceEndpoint) {
        try {
            return !resolveTarget(serviceEndpoint).customEndpoint();
        } catch (IllegalArgumentException malformed) {
            return false;
        }
    }

    /** What this connection's provider honours on a PUT, for every caller that signs or sends a conditional one. */
    public ProviderCapabilities capabilitiesOf(S3ConnectionEntity connection) {
        return ProviderCapabilities.of(ProviderCapabilities.Provider.of(isAwsConnection(connection)));
    }

    /**
     * Whether {@code id} names a region of the commercial AWS partition this SDK knows, exact case.
     * Checked against a fixed set, never through {@code Region.of}, which interns whatever it is
     * given: a caller-supplied string must not become a region, a cached client or a request.
     */
    public static boolean isCommercialAwsRegion(String id) {
        return id != null && COMMERCIAL_AWS_REGIONS.contains(id);
    }

    /** {@link #isCommercialAwsRegion}, but in any partition: GovCloud and China included. */
    public static boolean isAwsRegion(String id) {
        return id != null && AWS_REGIONS.contains(id);
    }

    /**
     * The region a bucket created on this AWS connection goes to when the request names none: the
     * one the connection chose, else the one the endpoint spells out, or us-east-1 for an endpoint
     * that names none and is signed for it (blank, {@code s3.amazonaws.com}, {@code s3-external-1.amazonaws.com}, either under a
     * bucket). Empty for any other AWS host (FIPS, GovCloud, an unknown region), where defaulting
     * would create the bucket somewhere the user never chose. Not meaningful for a custom endpoint;
     * ask {@link #isAwsConnection} first.
     */
    public Optional<String> endpointAwsRegion(S3ConnectionEntity connection) {
        String chosen = connection.getRegion();
        if (chosen != null) {
            return Optional.of(chosen).filter(S3ClientProvider::isCommercialAwsRegion);
        }
        Target target = resolveTarget(connection.getServiceEndpoint());
        if (target.namedRegionId() != null) {
            return isCommercialAwsRegion(target.namedRegionId())
                    ? Optional.of(target.namedRegionId())
                    : Optional.empty();
        }
        return target.usEast1Host() ? Optional.of(DEFAULT_REGION.id()) : Optional.empty();
    }

    /**
     * A gateway on this connection whose client signs and sends in {@code region}, scoped exactly as
     * {@link #getStorageGateway(S3ConnectionEntity, String)} scopes. That gateway itself when the
     * endpoint already names the region, so no second client is cached for it. Only for an AWS
     * connection, and only for a region {@link #isCommercialAwsRegion} accepts.
     */
    public StorageGateway getRegionalStorageGateway(S3ConnectionEntity connection, String region) {
        if (!isCommercialAwsRegion(region)) {
            throw new IllegalArgumentException("Not a commercial AWS region: " + region);
        }
        if (endpointAwsRegion(connection).filter(region::equals).isPresent()) {
            return getStorageGateway(connection, null);
        }
        return ownScope(
                connection,
                createGeneralGateway(
                        keySourceOf(connection),
                        "https://s3.%s.%s".formatted(region, awsHostSuffix(region)),
                        null,
                        ClientTimeouts.API,
                        ClientTimeouts.API_LONG_RUNNING_CALL,
                        RegionHints.inMemory(),
                        userKeysOf(connection)));
    }

    /**
     * The region to build {@link #probeUrl} with, never a guess: empty means the bucket cannot be
     * addressed and no request may be made. A custom endpoint always answers, since its host does
     * not depend on the region.
     */
    public Optional<Region> probeRegion(S3ConnectionEntity connection, String bucket) {
        Target target = resolveTarget(connection.getServiceEndpoint());
        if (target.customEndpoint()) {
            return Optional.of(target.region());
        }
        ClientKey key = new ClientKey(
                keySourceOf(connection), connection.getServiceEndpoint(), ClientTimeouts.API, connection.getRegion());
        try (LeasedClient leased = leaserFor(key, RegionHints.inMemory(), null, userKeysOf(connection))
                .lease()) {
            return confirmedAwsRegion(leased.presigners(), bucket);
        }
    }

    /**
     * The AWS branch of {@link #probeRegion}, apart so a test can drive it with a mocked client.
     * Empty for a guessed region.
     *
     * Takes a {@link Function} because that is what {@link LeasedClient#presigners()} declares.
     */
    static Optional<Region> confirmedAwsRegion(Function<String, S3Presigner> presigners, String bucket) {
        if (!(presigners instanceof AwsBucketPresigners aws)) {
            return Optional.empty();
        }
        ResolvedRegion resolved = aws.resolveRegion(bucket);
        return resolved.confirmed() ? Optional.of(resolved.region()) : Optional.empty();
    }

    /**
     * Gateway from raw credentials, with {@link ClientTimeouts#API} and
     * {@link ClientTimeouts#API_LONG_RUNNING_CALL}. One client serves every bucket on the
     * connection; presigners are per-bucket-region (see class doc).
     *
     * @param region the signing region the connection chose, or null to let the endpoint decide
     * @param role the role the key pair assumes, or null to sign with the key pair itself
     */
    public StorageGateway createGeneralGateway(
            String accessKey, String secretKey, String serviceEndpoint, String region, AssumeRole role) {
        return createGeneralGateway(
                keySourceOf(accessKey, secretKey, role, serviceEndpoint, region), serviceEndpoint, region);
    }

    /**
     * Gateway whose keys come from {@code keys}, with {@link ClientTimeouts#API} and
     * {@link ClientTimeouts#API_LONG_RUNNING_CALL}.
     *
     * @param region the signing region the connection chose, or null to let the endpoint decide
     */
    public StorageGateway createGeneralGateway(KeySource keys, String serviceEndpoint, String region) {
        return createGeneralGateway(
                keys,
                serviceEndpoint,
                region,
                ClientTimeouts.API,
                ClientTimeouts.API_LONG_RUNNING_CALL,
                RegionHints.inMemory(),
                null);
    }

    /**
     * @param chosenRegion the region the connection chose, or null to let the endpoint decide
     * @param longRunningCallTimeouts see {@link ClientTimeouts#API_LONG_RUNNING_CALL}; null to
     *     leave those calls under {@code timeouts}
     * @param userKeys the keys every request and link signs with; null to sign with the client's
     *     own
     */
    private StorageGateway createGeneralGateway(
            KeySource keys,
            String serviceEndpoint,
            String chosenRegion,
            ClientTimeouts timeouts,
            ClientTimeouts longRunningCallTimeouts,
            RegionHints regionHints,
            UserKeys userKeys) {
        boolean aws = isAwsEndpoint(serviceEndpoint);
        ClientKey key = new ClientKey(keys, serviceEndpoint, timeouts, aws ? chosenRegion : null);
        return new V2StorageGateway(
                leaserFor(key, regionHints, chosenRegion, userKeys),
                longRunningCallTimeouts,
                ProviderCapabilities.of(ProviderCapabilities.Provider.of(aws)));
    }

    private String awsHomeRegion(String serviceEndpoint, String chosenRegion) {
        return chosenRegion != null && isAwsEndpoint(serviceEndpoint) ? chosenRegion : null;
    }

    /**
     * Leases a client from the cache for each call. Closing the {@link LeasedClient} releases that
     * lease once.
     */
    private ClientLeaser leaserFor(ClientKey key, RegionHints regionHints, String chosenRegion, UserKeys userKeys) {
        return () -> {
            BoundedCloseableCache<ClientKey, ClientBundle>.Lease lease = clients.acquire(key, this::buildClientBundle);
            LeasedClient shared = new LeasedClient() {
                @Override
                public S3Client client() {
                    return lease.value().client();
                }

                @Override
                public Function<String, S3Presigner> presigners() {
                    return lease.value().presigners();
                }

                @Override
                public int maxPresignMinutes() {
                    return sessionMinutesLeft(lease.value().credentials().linkProvider());
                }

                @Override
                public void close() {
                    lease.release();
                }
            };
            // The user's keys go on first, so the region correction's own calls carry them too.
            LeasedClient live = userKeys == null
                    ? shared
                    : UserKeySigning.signingWith(
                            shared,
                            userKeys.keys().provider(),
                            userKeys.keys().linkProvider(),
                            () -> sessionMinutesLeft(userKeys.keys().linkProvider()),
                            userKeys.dropRefused());
            if (!(lease.value().presigners() instanceof FixedPresigner custom)) {
                return live;
            }
            Function<String, S3Presigner> presignerIn = userKeys == null
                    ? custom::in
                    : region -> UserKeySigning.presignerSigningWith(
                            custom.in(region), userKeys.keys().linkProvider());
            return chosenRegion != null
                    ? RegionCorrectingS3Client.signingFor(live, custom.ownRegion, chosenRegion, presignerIn)
                    : RegionCorrectingS3Client.correcting(live, custom.ownRegion, presignerIn, regionHints);
        };
    }

    private ClientBundle buildClientBundle(ClientKey key) {
        Target target = resolveTarget(key.serviceEndpoint());
        Region home = key.homeRegion() == null ? null : Region.of(key.homeRegion());
        Region signing = home != null ? home : target.region();
        ConnectionCredentials owned =
                key.keys().open(signing, key.timeouts(), target.customEndpoint() ? key.serviceEndpoint() : null);
        try {
            S3Client client = buildClient(
                    target, signing, owned.provider(), key.timeouts(), key.keys() instanceof UserKeysPerRequest);
            AwsCredentialsProvider links = owned.linkProvider();
            PresignerSource presigners = target.customEndpoint()
                    ? new FixedPresigner(
                            buildCustomEndpointPresigner(target, links, target.region()),
                            target.region().id(),
                            region -> buildCustomEndpointPresigner(target, links, region))
                    : new AwsBucketPresigners(links, client, home != null ? home : target.namedRegion());
            return new ClientBundle(client, presigners, owned);
        } catch (RuntimeException e) {
            owned.close();
            throw e;
        }
    }

    /** Per call, since the session renews. Floored at one: some providers read zero as no expiry. */
    private int sessionMinutesLeft(AwsCredentialsProvider credentials) {
        return credentials
                .resolveCredentials()
                .expirationTime()
                .map(expiry -> (int)
                        Math.clamp(Duration.between(clock.instant(), expiry).toMinutes(), 1, Integer.MAX_VALUE))
                .orElse(Integer.MAX_VALUE);
    }

    /** @param providerStorage whether this is the provider's own endpoint, which may be on a private address */
    private S3Client buildClient(
            Target target,
            Region region,
            AwsCredentialsProvider credentials,
            ClientTimeouts timeouts,
            boolean providerStorage) {
        var builder = S3Client.builder()
                .httpClientBuilder(
                        providerStorage
                                ? GuardedHttp.providerStorageClientBuilder(endpointPolicy)
                                : GuardedHttp.clientBuilder(endpointPolicy))
                .credentialsProvider(credentials)
                .region(region)
                // The SDK's default CRC32 checksums are rejected by older MinIO and IDrive e2.
                .requestChecksumCalculation(RequestChecksumCalculation.WHEN_REQUIRED)
                .responseChecksumValidation(ResponseChecksumValidation.WHEN_REQUIRED)
                .overrideConfiguration(ClientOverrideConfiguration.builder()
                        .apiCallTimeout(timeouts.apiCallTimeout())
                        .apiCallAttemptTimeout(timeouts.apiCallAttemptTimeout())
                        .build());
        if (target.customEndpoint()) {
            builder.endpointOverride(target.endpoint()).forcePathStyle(true);
        } else {
            builder.crossRegionAccessEnabled(true);
        }
        return builder.build();
    }

    /** Path-style presigner pinned to the custom endpoint, signing for {@code region}. */
    private S3Presigner buildCustomEndpointPresigner(Target target, AwsCredentialsProvider credentials, Region region) {
        return S3Presigner.builder()
                .credentialsProvider(credentials)
                .region(region)
                .endpointOverride(target.endpoint())
                .serviceConfiguration(
                        S3Configuration.builder().pathStyleAccessEnabled(true).build())
                .build();
    }

    /**
     * One fixed presigner for every bucket on a custom-endpoint connection, signing for the
     * client's own region, plus one per other region a bucket is found to need.
     */
    static final class FixedPresigner implements PresignerSource {
        private final S3Presigner presigner;
        final String ownRegion;
        private final Function<Region, S3Presigner> forRegion;
        private final RegionPresigners others = new RegionPresigners();

        FixedPresigner(S3Presigner presigner, String ownRegion, Function<Region, S3Presigner> forRegion) {
            this.presigner = presigner;
            this.ownRegion = ownRegion;
            this.forRegion = forRegion;
        }

        @Override
        public S3Presigner apply(String bucket) {
            return presigner;
        }

        S3Presigner in(String region) {
            return region.equals(ownRegion) ? presigner : others.get(region, r -> forRegion.apply(Region.of(r)));
        }

        @Override
        public void close() {
            try {
                others.close();
            } finally {
                presigner.close();
            }
        }
    }

    /**
     * A bucket's AWS region. {@code confirmed} is false only for a last-resort guess that S3 never
     * stated. A wrong guess only breaks a presigned link, but an unsigned probe must not be sent to
     * a guessed host.
     */
    public record ResolvedRegion(Region region, boolean confirmed) {}

    /**
     * Presigners for real AWS, one per bucket region. {@code crossRegionAccessEnabled} redirects
     * the client, not a browser opening the URL, so a link must be signed for the bucket's own
     * region.
     */
    static final class AwsBucketPresigners implements PresignerSource {

        private final AwsCredentialsProvider credentials;
        private final S3Client client;
        private final Region namedRegion;
        private final Map<String, S3Presigner> byBucket = new ConcurrentHashMap<>();
        private final RegionPresigners byRegion = new RegionPresigners();

        AwsBucketPresigners(AwsCredentialsProvider credentials, S3Client client, Region namedRegion) {
            this.credentials = credentials;
            this.client = client;
            this.namedRegion = namedRegion;
        }

        @Override
        public S3Presigner apply(String bucket) {
            return byBucket.computeIfAbsent(bucket, this::buildForBucket);
        }

        /**
         * {@code byBucket} holds the same instances as {@code byRegion}, so this closes them all
         * once.
         */
        @Override
        public void close() {
            byRegion.close();
        }

        private S3Presigner buildForBucket(String bucket) {
            Region region = resolveRegion(bucket).region();
            return byRegion.get(
                    region.id(),
                    r -> S3Presigner.builder()
                            .credentialsProvider(credentials)
                            .region(region)
                            .build());
        }

        /**
         * Asks S3 first, since a bucket can live outside the region its endpoint names. Keys often
         * lack {@code s3:GetBucketLocation}; then the region S3 states in a response header is
         * used.
         */
        ResolvedRegion resolveRegion(String bucket) {
            try {
                Region located = fromLocationConstraint(
                        client.getBucketLocation(b -> b.bucket(bucket)).locationConstraintAsString());
                return new ResolvedRegion(located, true);
            } catch (S3Exception refused) {
                // Only a permission refusal leaves the region worth working out. A missing bucket
                // or a wrong key is the answer the caller needs, not a link built on a guess.
                if (!deniedPermission(refused)) {
                    throw refused;
                }
                Region announced = announcedRegion(bucket);
                if (announced != null) {
                    return new ResolvedRegion(announced, true);
                }
                return new ResolvedRegion(namedRegion != null ? namedRegion : DEFAULT_REGION, false);
            }
        }

        private static boolean deniedPermission(S3Exception error) {
            return error.awsErrorDetails() != null
                    && "AccessDenied".equals(error.awsErrorDetails().errorCode());
        }

        /** us-east-1 reports an empty/null LocationConstraint (the legacy "US"); the legacy "EU" is eu-west-1. */
        private static Region fromLocationConstraint(String location) {
            return RegionCorrectingS3Client.statedRegion(location)
                    .map(Region::of)
                    .orElse(DEFAULT_REGION);
        }

        /** Every S3 answer names the bucket's region, including the one refusing a HEAD. */
        private Region announcedRegion(String bucket) {
            try {
                return regionOrNull(client.headBucket(b -> b.bucket(bucket)).bucketRegion());
            } catch (S3Exception refused) {
                return refused.awsErrorDetails() == null
                        ? null
                        : regionOrNull(refused.awsErrorDetails()
                                .sdkHttpResponse()
                                .firstMatchingHeader("x-amz-bucket-region")
                                .orElse(null));
            } catch (SdkException unreachable) {
                return null;
            }
        }

        private static Region regionOrNull(String region) {
            return region == null || region.isBlank() ? null : Region.of(region);
        }
    }

    /**
     * How to address and sign for a connection. {@code namedRegion} is set only when the endpoint
     * names a region, which is a hint about the bucket, not knowledge.
     */
    private record Target(
            boolean customEndpoint,
            URI endpoint,
            Region region,
            Region namedRegion,
            String namedRegionId,
            boolean usEast1Host) {}

    private Target resolveTarget(String serviceEndpoint) {
        if (serviceEndpoint == null || serviceEndpoint.isBlank()) {
            // AWS global endpoint — cross-region access resolves the bucket's region.
            return new Target(false, null, DEFAULT_REGION, null, null, true);
        }
        URI uri = Endpoints.toUri(serviceEndpoint);
        String host = (uri.getHost() != null ? uri.getHost() : serviceEndpoint).toLowerCase(Locale.ROOT);
        if (host.endsWith("amazonaws.com")) {
            Matcher m = AWS_REGION.matcher(host);
            String namedId = m.find() ? m.group(1) : null;
            Region named = namedId != null ? Region.of(namedId) : null;
            return new Target(
                    false,
                    null,
                    named != null ? named : DEFAULT_REGION,
                    named,
                    namedId,
                    AWS_US_EAST_1_HOST.matcher(host).find());
        }
        // Custom S3-compatible endpoint: path-style, first signed for the region its host names, if
        // any. Only a guess: a refusal naming another region corrects it (RegionCorrectingS3Client).
        Region guess = EndpointRegions.of(host).map(Region::of).orElse(DEFAULT_REGION);
        return new Target(true, uri, guess, null, null, false);
    }

    /**
     * The base URL an unsigned probe of this bucket goes to: the same host and addressing style as
     * {@link #buildClient}. On AWS, {@code region} must be what {@link #probeRegion} returned; a
     * custom endpoint ignores it. A region that fails {@link PlainRegion} throws, since it would go
     * into a host name.
     */
    URI probeUrl(String serviceEndpoint, String bucket, Region region) {
        Target target = resolveTarget(serviceEndpoint);
        if (target.customEndpoint()) {
            // Appended, not resolve()d: resolve would drop the path of an endpoint mounted at
            // https://host/s3. The bucket passed PLAIN_BUCKET, so it needs no encoding.
            String endpoint = target.endpoint().toString();
            if (endpoint.endsWith("/")) {
                endpoint = endpoint.substring(0, endpoint.length() - 1);
            }
            return URI.create(endpoint + "/" + bucket);
        }
        String regionId = region.id();
        if (!PlainRegion.is(regionId)) {
            throw new IllegalArgumentException("Refusing to probe an unaddressable AWS region");
        }
        String host = "s3.%s.%s".formatted(regionId, awsHostSuffix(regionId));
        // A bucket with a dot in its name goes path-style, as in the SDK: the AWS certificate
        // covers one label under s3.<region>, so TLS would fail. Mirrors the web app's
        // awsVirtualHost.
        if (bucket.contains(".")) {
            return URI.create("https://%s/%s".formatted(host, bucket));
        }
        return URI.create("https://%s.%s".formatted(bucket, host));
    }

    /** Mirrors the web app's {@code awsPartition} (exposure-probe-url.ts). */
    static String awsPartition(String region) {
        if (region.startsWith("cn-")) {
            return "aws-cn";
        }
        if (region.startsWith("us-gov-")) {
            return "aws-us-gov";
        }
        if (region.startsWith("eusc-")) {
            return "aws-eusc";
        }
        return "aws";
    }

    /**
     * The DNS suffix a partition serves S3 under: China and the EU Sovereign Cloud have their own,
     * GovCloud keeps the commercial one. Under the wrong suffix a probe never reaches the bucket.
     * Mirrors the web app's {@code awsHostSuffix} (exposure-probe-url.ts).
     */
    static String awsHostSuffix(String region) {
        return switch (awsPartition(region)) {
            case "aws-cn" -> "amazonaws.com.cn";
            case "aws-eusc" -> "amazonaws.eu";
            default -> "amazonaws.com";
        };
    }
}
