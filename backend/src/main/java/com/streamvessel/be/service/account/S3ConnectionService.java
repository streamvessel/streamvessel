package com.streamvessel.be.service.account;

import com.streamvessel.be.controller.dto.settings.CreateBucketRequest;
import com.streamvessel.be.controller.dto.settings.CreatedBucketDto;
import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.provider.federation.FederatedConnectionLockedException;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.AssumeRole;
import com.streamvessel.be.service.BucketCreationException;
import com.streamvessel.be.service.ConnectionRegionHints;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.CorsOutcome;
import com.streamvessel.be.service.CorsService;
import com.streamvessel.be.service.CorsStatus;
import com.streamvessel.be.service.RoleSessionOpener;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.model.Bucket;
import com.streamvessel.be.service.model.ConnectionTestResult;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.BucketInfo;
import com.streamvessel.be.service.storage.BucketName;
import com.streamvessel.be.service.storage.PlainRegion;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.azure.AzureAccount;
import com.streamvessel.be.service.storage.azure.AzureCredential;
import com.streamvessel.be.util.BucketPath;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import java.util.stream.IntStream;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
@RequiredArgsConstructor
@Slf4j
public class S3ConnectionService {

    private static final String BUCKET_PATH_FIELD = "bucketPath";
    private static final String REGION_FIELD = "region";

    private static final String NO_SUCH_BUCKET = "NoSuchBucket";
    private static final String ACCESS_DENIED = "AccessDenied";
    private static final String BUCKET_FORBIDDEN = "BucketForbidden";
    private static final String PREFIX_FORBIDDEN = "PrefixForbidden";
    private static final String LIST_BUCKETS_DENIED = "ListBucketsDenied";
    private static final String STORAGE_REJECTED = "StorageRejected";

    // Mirrored by REGION_CODE_RE in the frontend's common/new-bucket.ts.
    private static final Pattern CUSTOM_CONSTRAINT = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._:-]{0,62}$");
    private static final String INVALID_BUCKET_NAME = "InvalidBucketName";
    private static final String INVALID_LOCATION_CONSTRAINT = "InvalidLocationConstraint";
    private static final String OPERATION_ABORTED = "OperationAborted";
    /** How long a freshly created bucket gets before its CORS is tried a second time. */
    private static final Duration CORS_RETRY_DELAY = Duration.ofSeconds(1);

    private static final Set<String> CORS_PROPAGATION_ERRORS = Set.of(NO_SUCH_BUCKET, OPERATION_ABORTED);

    private final S3ConnectionRepository s3ConnectionRepository;
    private final S3Service s3Service;
    private final EncryptorService encryptorService;
    private final ConnectionSecrets connectionSecrets;
    private final CorsService corsService;
    private final S3ClientProvider s3ClientProvider;
    private final ConnectionRegionHints connectionRegionHints;
    private final ApplicationEventPublisher events;

    @Transactional(readOnly = true)
    public S3ConnectionEntity getConnection(Long userId, UUID connectionId) {
        // 404 (not 500) when the connection is missing or owned by another user — the
        // lookup is scoped by userId, so a cross-user id simply resolves to no row.
        return s3ConnectionRepository
                .findByIdAndUserId(connectionId, userId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "S3 connection not found"));
    }

    @Transactional(readOnly = true)
    public List<S3ConnectionEntity> getConnections(Long userId) {
        return s3ConnectionRepository.findAllByUserId(userId);
    }

    @Transactional
    public SavedConnection createConnection(Long userId, S3ConnectionDto s3ConnectionDto, String origin) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setUserId(userId);
        // The only place a connector is chosen. An update reads it off the stored row, so a body
        // naming another one cannot turn a working connection into a row no S3 path will serve.
        connection.setConnector(Connector.orDefault(s3ConnectionDto.getConnector()));
        // Only on the way in. The column stopped being NOT NULL for the connectors that have no
        // secret, so nothing below refuses an S3 row without one, and every later operation on it
        // would report a secret it cannot read. An update omits it to keep the stored one.
        if (connection.getConnector() == Connector.S3) {
            requireProvided(s3ConnectionDto.getSecretKey(), "An S3 connection needs a secret key");
        } else if (connection.getConnector() == Connector.AZURE) {
            requirePresent(s3ConnectionDto.getSecretKey(), "An Azure connection needs a SAS token or an account key");
        }
        if (connection.getConnector().createdBySignIn()) {
            String name = connection.getConnector().wireName();
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "A %s connection is created by signing in (/api/%s)".formatted(name, name));
        }
        return saveConnection(s3ConnectionDto, origin, connection);
    }

    /**
     * Creates a connection whose credentials are provider tokens the caller stores beside it, such
     * as a Zoom sign-in. Still the one place a connector is chosen; nothing S3-shaped is set.
     */
    @Transactional
    public S3ConnectionEntity createOAuthConnection(
            Long userId, Connector connector, String connectionName, String account) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setUserId(userId);
        connection.setConnector(connector);
        connection.setConnectionName(connectionName);
        connection.setAccount(account);
        connection.setCorsAllowed(false);
        return s3ConnectionRepository.save(connection);
    }

    /** A reconnect may bring a changed login email; the row shows the current one. */
    @Transactional
    public S3ConnectionEntity updateAccount(Long userId, UUID connectionId, String account) {
        S3ConnectionEntity connection = getConnection(userId, connectionId);
        connection.setAccount(account);
        return s3ConnectionRepository.save(connection);
    }

    @Transactional
    public List<CorsOutcome> updateConnection(
            Long userId, UUID connectionId, S3ConnectionDto s3ConnectionDto, String origin) {
        S3ConnectionEntity connection = getConnection(userId, connectionId);
        // Refused for the row rather than field by field: this path writes every credential field
        // and can fire a CORS reconcile, so a row with no buckets would be corrupted and then used
        // to build a client.
        ConnectorGuard.requireObjectStorage(connection);
        requireNotFederated(connection);
        return saveConnection(s3ConnectionDto, origin, connection).corsOutcomes();
    }

    /** Saves the connection and, when CORS was requested with a browser origin, reports the per-bucket
     *  CORS outcome (empty otherwise). The save always succeeds — a CORS failure is reported, not fatal —
     *  but {@code corsAllowed} is reconciled to reflect whether CORS actually took. */
    @Transactional
    public SavedConnection saveConnection(
            S3ConnectionDto s3ConnectionDto, String origin, S3ConnectionEntity connection) {
        requireFieldsOfConnector(s3ConnectionDto, connection.getConnector());
        if (connection.getConnector() == Connector.AZURE) {
            normaliseAzureFields(s3ConnectionDto);
            if (connection.getId() != null && s3ConnectionDto.getSecretKey() == null) {
                requireTheAccountOfTheStoredSecret(s3ConnectionDto, connection);
            }
        }
        if (ConnectorGuard.isObjectStorage(connection.getConnector())) {
            requireAllowedEndpoint(s3ConnectionDto.getServiceEndpoint());
        }
        boolean existing = connection.getId() != null;
        boolean sameAccount = Objects.equals(connection.getServiceEndpoint(), s3ConnectionDto.getServiceEndpoint())
                && Objects.equals(connection.getAccessKey(), s3ConnectionDto.getAccessKey());
        setEntityFieldsFromDto(s3ConnectionDto, connection);
        requireKnownAwsRegion(connection.getServiceEndpoint(), connection.getRegion());
        // CORS can only be configured for a concrete browser origin; without one no
        // bucket CORS is applied, so don't persist corsAllowed=true — it would
        // misrepresent the connection as CORS-enabled. A connector with no buckets has nothing to
        // configure either, and asking would reach the credential chokepoint after the write.
        boolean configureCors = s3ConnectionDto.isCorsAllowed()
                && origin != null
                && !origin.isBlank()
                && ConnectorGuard.isObjectStorage(connection.getConnector());
        connection.setCorsAllowed(configureCors);
        var connectionEntity = s3ConnectionRepository.save(connection);
        if (existing && !sameAccount) {
            // Another endpoint or account answers in regions of its own. Cleared on the row, even
            // when this copy read none (a concurrent request may have learned one since), and on
            // this copy, so the CORS pass below does not sign by the old ones.
            connectionRegionHints.forget(connectionEntity.getId());
            connectionEntity.setRegionHints(null);
        }
        if (!configureCors) {
            return new SavedConnection(connectionEntity, List.of());
        }
        List<CorsOutcome> outcomes = setCorsForAllBuckets(connectionEntity, origin);
        // Reconcile the flag with reality: if any bucket genuinely failed (not merely "provider has no
        // CORS API", which still permits the browser), CORS isn't actually enabled — don't let the
        // stored flag claim it is (same integrity contract as the no-origin case above).
        if (!outcomes.stream().allMatch(o -> o.status().isCorsEffective())) {
            connectionEntity.setCorsAllowed(false);
            connectionEntity = s3ConnectionRepository.save(connectionEntity);
        }
        return new SavedConnection(connectionEntity, outcomes);
    }

    @Transactional(readOnly = true)
    public List<CorsOutcome> setCorsForAllBuckets(Long userId, UUID connectionId, String origin) {
        var connection = getConnection(userId, connectionId);
        return setCorsForAllBuckets(connection, origin);
    }

    /** Writes nothing on a federated connection: its provider sets CORS. */
    @Transactional(readOnly = true)
    public List<CorsOutcome> setCorsForAllBuckets(S3ConnectionEntity s3ConnectionEntity, String origin) {
        if (s3ConnectionEntity.isFederated()) {
            return List.of();
        }
        var buckets = getConnectionBuckets(s3ConnectionEntity);
        // One thread-safe gateway serves every bucket on the connection (design §4.3-C):
        // v2 resolves the region without a per-bucket client, so there's no reason to rebuild.
        var gateway = s3ClientProvider.getStorageGateway(s3ConnectionEntity, null);
        return corsOfEach(
                s3ConnectionEntity.getConnector(), buckets, bucket -> corsService.setCors(gateway, bucket, origin));
    }

    /**
     * Azure's CORS rules are the account's, so one container answers for all of them. Written once per
     * container side by side, each write would lose the others'.
     */
    private static List<CorsOutcome> corsOfEach(
            Connector connector, List<String> buckets, Function<String, CorsOutcome> cors) {
        if (connector != Connector.AZURE) {
            return buckets.stream().parallel().map(cors).toList();
        }
        if (buckets.isEmpty()) {
            return List.of();
        }
        CorsOutcome outcome = cors.apply(buckets.getFirst());
        return buckets.stream().map(outcome::forBucket).toList();
    }

    /**
     * Owner-only. Turns {@code corsAllowed} back on when the rule takes. Not transactional: the flag
     * is set by one statement after the storage write, not by saving a row read before it.
     */
    public CorsOutcome setCorsForBucket(Long userId, UUID connectionId, String bucket, String origin) {
        if (bucket == null || bucket.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "A bucket is required");
        }
        S3ConnectionEntity connection = getConnection(userId, connectionId);
        if (connection.isFederated()) {
            return CorsOutcome.of(bucket, CorsStatus.PROVIDER_MANAGED);
        }
        CorsOutcome outcome =
                corsService.setCors(s3ClientProvider.getStorageGateway(connection, bucket), bucket, origin);
        if (outcome.status().isCorsEffective() && !connection.isCorsAllowed()) {
            s3ConnectionRepository.allowCors(connection.getId());
        }
        return outcome;
    }

    /**
     * The CORS on one bucket the caller can reach, owner or share recipient. A federated
     * connection's provider sets it, so it is not read.
     */
    public CorsOutcome checkCors(ConnectionAccess access, String bucket) {
        if (bucket == null || bucket.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "A bucket is required");
        }
        if (access.connection().isFederated()) {
            return CorsOutcome.of(bucket, CorsStatus.PROVIDER_MANAGED);
        }
        // UNRESTRICTED: a session caller carries no second restriction, where an MCP token does.
        return corsService.checkCors(s3ClientProvider.getStorageGateway(access, Grant.UNRESTRICTED, bucket), bucket);
    }

    /**
     * Creates a bucket on one of the caller's own connections. Owner-only, as {@code POST /cors}
     * is: a recipient, or anyone else, gets the same 404 as for a connection that does not exist.
     * A scoped connection is refused here for its error code, and its gateway refuses as well.
     *
     * On AWS the client is built for the target region's own endpoint, so it signs and sends there,
     * and the constraint names that region except in us-east-1, which S3 refuses as a constraint.
     * The region is the requested one (blank counts as none), else the one the endpoint names; only
     * an endpoint signed for us-east-1 without naming a region falls back to it.
     *
     * A custom endpoint keeps the connection's own client, and a requested region is sent as the
     * constraint exactly as given, since each provider spells its own (an R2 location hint such as
     * {@code wnam}, a B2 or Wasabi region, a Ceph {@code zonegroup:placement-target}); with none,
     * no constraint is sent. It only ever travels in the request body, so it is held to a bounded,
     * plain charset rather than a list.
     *
     * Re-creating a bucket the caller already owns answers 200 on AWS us-east-1 (and on MiniStack)
     * rather than {@code BucketAlreadyOwnedByYou}; the web app refuses names it already lists, so
     * no {@code HeadBucket} is spent asking first.
     *
     * Not transactional, like {@link #getConnectionBuckets(Long, UUID)}: no pooled connection is
     * held across the S3 round trips.
     */
    public CreatedBucketDto createBucket(Long userId, UUID connectionId, CreateBucketRequest request, String origin) {
        S3ConnectionEntity connection = getConnection(userId, connectionId);
        ConnectorGuard.requireObjectStorage(connection);
        if (BucketPath.parse(connection.getBucketPath()).isScoped()) {
            throw new BucketCreationException(HttpStatus.FORBIDDEN, "ScopedConnection");
        }
        String name = request.name();
        boolean azure = connection.getConnector() == Connector.AZURE;
        if (!BucketName.isValid(name) || (azure && !isContainerName(name))) {
            throw new BucketCreationException(HttpStatus.BAD_REQUEST, INVALID_BUCKET_NAME);
        }

        String region;
        String constraint;
        StorageGateway gateway;
        if (s3ClientProvider.isAwsConnection(connection)) {
            region = awsTargetRegion(connection, request.region());
            constraint = S3ClientProvider.DEFAULT_REGION.id().equals(region) ? null : region;
            gateway = s3ClientProvider.getRegionalStorageGateway(connection, region);
        } else if (azure) {
            // The storage account has a region; its containers have none to choose.
            region = null;
            constraint = null;
            gateway = s3ClientProvider.getStorageGateway(connection, null);
        } else {
            region = customConstraint(request.region());
            constraint = region;
            gateway = s3ClientProvider.getStorageGateway(connection, null);
        }
        try {
            gateway.createBucket(name, constraint);
        } catch (StorageException ex) {
            throw creationRefusal(ex);
        }

        CorsOutcome cors = null;
        if (connection.isFederated()) {
            cors = CorsOutcome.of(name, CorsStatus.PROVIDER_MANAGED);
        } else if (connection.isCorsAllowed() && origin != null && !origin.isBlank()) {
            cors = setCorsOnNewBucket(gateway, name, origin);
        }
        return new CreatedBucketDto(name, region, cors);
    }

    /** Azure's rule for a container, beyond what {@link BucketName} asks of a bucket. */
    private static boolean isContainerName(String name) {
        return !name.contains(".") && !name.contains("--");
    }

    private String awsTargetRegion(S3ConnectionEntity connection, String requested) {
        if (requested != null && !requested.isBlank()) {
            if (!S3ClientProvider.isCommercialAwsRegion(requested)) {
                throw new BucketCreationException(HttpStatus.BAD_REQUEST, INVALID_LOCATION_CONSTRAINT);
            }
            return requested;
        }
        return s3ClientProvider
                .endpointAwsRegion(connection)
                .orElseThrow(() -> new BucketCreationException(HttpStatus.BAD_REQUEST, INVALID_LOCATION_CONSTRAINT));
    }

    private static String customConstraint(String requested) {
        if (requested == null || requested.isBlank()) {
            return null;
        }
        if (!CUSTOM_CONSTRAINT.matcher(requested).matches()) {
            throw new BucketCreationException(HttpStatus.BAD_REQUEST, INVALID_LOCATION_CONSTRAINT);
        }
        return requested;
    }

    /**
     * A bucket just created outside us-east-1 can briefly answer {@code PutBucketCors} with
     * {@code NoSuchBucket} or {@code OperationAborted} while it propagates, hence the one retry for
     * those two. The bucket exists either way, so a failure is reported, never thrown.
     */
    private CorsOutcome setCorsOnNewBucket(StorageGateway gateway, String bucket, String origin) {
        CorsOutcome outcome = corsService.setCors(gateway, bucket, origin);
        // The error is the provider's code for a service failure (CorsService#reason), else a message.
        boolean propagating = outcome.status() == CorsStatus.FAILED
                && outcome.error() != null
                && CORS_PROPAGATION_ERRORS.contains(outcome.error());
        if (!propagating) {
            return outcome;
        }
        try {
            Thread.sleep(CORS_RETRY_DELAY);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return outcome;
        }
        return corsService.setCors(gateway, bucket, origin);
    }

    /**
     * A provider's refusal as one the client can word: 400, 403 and 409 keep their status, any other
     * 4xx becomes 400, since a 401 from this API reads as an expired session and a 404 as a missing
     * connection. Server-side (5xx) and client-side failures are rethrown and answer 500.
     */
    static RuntimeException creationRefusal(StorageException ex) {
        String code = ex.getErrorCode();
        int status = ex.getStatusCode();
        if (ex.isNotImplemented()) {
            return new BucketCreationException(HttpStatus.NOT_IMPLEMENTED, code != null ? code : "NotImplemented");
        }
        if (OPERATION_ABORTED.equals(code)) {
            return new BucketCreationException(HttpStatus.CONFLICT, code);
        }
        if (ex.getKind() != StorageException.Kind.SERVICE || status < 400 || status >= 500) {
            return ex;
        }
        return switch (status) {
            case 403 -> new BucketCreationException(HttpStatus.FORBIDDEN, code != null ? code : ACCESS_DENIED);
            case 409 -> new BucketCreationException(HttpStatus.CONFLICT, code);
            default -> new BucketCreationException(HttpStatus.BAD_REQUEST, code);
        };
    }

    /** A missing id deletes nothing and answers as a delete did. A federated connection is refused. */
    @Transactional
    public void deleteConnection(Long userId, UUID connectionId) {
        s3ConnectionRepository
                .findByIdAndUserId(connectionId, userId)
                .ifPresent(S3ConnectionService::requireNotFederated);
        s3ConnectionRepository.deleteByIdAndUserId(connectionId, userId);
        events.publishEvent(new ConnectionDeletedEvent(userId, connectionId));
    }

    /** The provider sign-in owns a federated connection, so the user cannot edit, test or delete it. */
    private static void requireNotFederated(S3ConnectionEntity connection) {
        if (connection.isFederated()) {
            throw new FederatedConnectionLockedException(connection.getId());
        }
    }

    /**
     * Which fields a connection needs, given what it connects to. A plain refusal rather than a
     * constraint on the DTO, because the required set depends on the connector and no conditional
     * bean validation exists anywhere in this codebase. The name is required of every connector
     * and is checked by its annotation, not here.
     */
    private static void requireFieldsOfConnector(S3ConnectionDto s3ConnectionDto, Connector connector) {
        if (connector == Connector.S3) {
            requireProvided(s3ConnectionDto.getAccessKey(), "An S3 connection needs an access key");
            requireProvided(s3ConnectionDto.getServiceEndpoint(), "An S3 connection needs a service endpoint");
        } else if (connector == Connector.GITHUB) {
            requirePresent(s3ConnectionDto.getAccount(), "A GitHub connection needs the account it belongs to");
        } else if (connector == Connector.AZURE) {
            requirePresent(s3ConnectionDto.getAccessKey(), "An Azure connection needs a storage account name");
        }
    }

    /**
     * The fields as they are stored: the endpoint is never left blank, which everywhere else means
     * AWS, and the secret is the bare token or key, however it was pasted.
     */
    private static void normaliseAzureFields(S3ConnectionDto dto) {
        String account = dto.getAccessKey().strip().toLowerCase(Locale.ROOT);
        if (!AzureAccount.isAccountName(account)) {
            throw new InvalidConnectionFieldException(
                    "accessKey",
                    "InvalidAccountName",
                    "A storage account name is 3 to 24 lowercase letters and digits");
        }
        dto.setAccessKey(account);
        dto.setServiceEndpoint(azureField(
                "serviceEndpoint",
                "InvalidServiceEndpoint",
                () -> AzureAccount.endpointOf(account, dto.getServiceEndpoint())));
        if (dto.getSecretKey() != null) {
            dto.setSecretKey(
                    azureField("secretKey", "InvalidAzureSecret", () -> AzureCredential.normalise(dto.getSecretKey())));
        }
    }

    /**
     * A SAS token goes out whole on every request, so sending the stored one to another address would
     * give it away.
     */
    private static void requireTheAccountOfTheStoredSecret(S3ConnectionDto dto, S3ConnectionEntity stored) {
        if (!Objects.equals(dto.getServiceEndpoint(), stored.getServiceEndpoint())
                || !Objects.equals(dto.getAccessKey(), stored.getAccessKey())) {
            throw new InvalidConnectionFieldException(
                    "secretKey",
                    "SecretRequired",
                    "Enter the SAS token or account key again to use another account or endpoint");
        }
    }

    private static String azureField(String field, String errorCode, Supplier<String> value) {
        try {
            return value.get();
        } catch (IllegalArgumentException invalid) {
            throw new InvalidConnectionFieldException(field, errorCode, invalid.getMessage());
        }
    }

    /**
     * Provided, not non-blank: a blank service endpoint is AWS's global one, and these two replace
     * annotations that accepted an empty string. Rejecting blank here would refuse every AWS
     * connection that relies on it.
     */
    private static void requireProvided(String value, String message) {
        if (value == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
        }
    }

    /** Refused on the way in so the user hears why; every client enforces the same rule on connect. */
    private void requireAllowedEndpoint(String serviceEndpoint) {
        s3ClientProvider.endpointRefusal(serviceEndpoint).ifPresent(reason -> {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, reason);
        });
    }

    private static void requirePresent(String value, String message) {
        if (value == null || value.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
        }
    }

    private void setEntityFieldsFromDto(S3ConnectionDto s3ConnectionDto, S3ConnectionEntity connection) {
        boolean isS3 = connection.getConnector() == Connector.S3;
        connection.setConnectionName(s3ConnectionDto.getConnectionName());
        connection.setAccount(s3ConnectionDto.getAccount());
        // Credentials only where they can be used. No storage path serves another connector and an
        // update of one is refused, so anything stored here could never be spent or cleared.
        boolean hasKeys = ConnectorGuard.isObjectStorage(connection.getConnector());
        connection.setAccessKey(hasKeys ? s3ConnectionDto.getAccessKey() : null);
        connection.setServiceEndpoint(hasKeys ? s3ConnectionDto.getServiceEndpoint() : null);
        applyBucketPath(s3ConnectionDto, connection);
        if (!isS3) {
            connection.setRegion(null);
        } else if (s3ConnectionDto.getRegion() != null) {
            connection.setRegion(chosenRegion(s3ConnectionDto.getRegion()));
        }
        if (isS3) {
            applyAssumeRole(s3ConnectionDto, connection);
        } else {
            clearAssumeRole(connection);
        }
        connection.setCorsAllowed(s3ConnectionDto.isCorsAllowed());

        // set new secret key only in case if it was supplied
        if (hasKeys && s3ConnectionDto.getSecretKey() != null) {
            connection.setSalt(encryptorService.createSalt());
            connection.setSecretKey(encryptorService.encrypt(s3ConnectionDto.getSecretKey(), connection.getSalt()));
        }
    }

    /** Absent keeps the stored value, empty clears it, as for {@link #applyBucketPath}. */
    private void applyAssumeRole(S3ConnectionDto s3ConnectionDto, S3ConnectionEntity connection) {
        if (s3ConnectionDto.getAssumeRole() != null) {
            connection.setAssumeRole(s3ConnectionDto.getAssumeRole());
        }
        if (s3ConnectionDto.getRoleArn() != null) {
            connection.setRoleArn(AssumeRole.trimmedOrNull(s3ConnectionDto.getRoleArn()));
        }
        if (s3ConnectionDto.getStsEndpoint() != null) {
            connection.setStsEndpoint(AssumeRole.trimmedOrNull(s3ConnectionDto.getStsEndpoint()));
        }
        if (s3ConnectionDto.getExternalId() != null) {
            connection.setExternalId(AssumeRole.trimmedOrNull(s3ConnectionDto.getExternalId()));
        }
        requireUsableRole(
                connection.isAssumeRole(),
                connection.getRoleArn(),
                connection.getStsEndpoint(),
                connection.getServiceEndpoint());
    }

    /** Shared by save and test, so neither accepts what the other refuses. */
    private void requireUsableRole(boolean assumeRole, String roleArn, String stsEndpoint, String serviceEndpoint) {
        if (!assumeRole) {
            return;
        }
        if (roleArn == null && s3ClientProvider.isAwsEndpoint(serviceEndpoint)) {
            throw new InvalidConnectionFieldException(
                    RoleSessionOpener.ROLE_ARN_FIELD, "RoleArnRequired", "roleArn is required to assume a role on AWS");
        }
        if (stsEndpoint != null) {
            s3ClientProvider.stsEndpointRefusal(stsEndpoint).ifPresent(reason -> {
                throw new InvalidConnectionFieldException(
                        RoleSessionOpener.STS_ENDPOINT_FIELD, "InvalidStsEndpoint", reason);
            });
        }
    }

    /** A connector with no key pair has nothing to assume a role with. */
    private static void clearAssumeRole(S3ConnectionEntity connection) {
        connection.setAssumeRole(false);
        connection.setRoleArn(null);
        connection.setStsEndpoint(null);
        connection.setExternalId(null);
    }

    /**
     * Absent leaves the stored scope alone; present-but-empty removes it. Unlike every other field
     * here, this one is a restriction, so a client that PUTs a body without it — an older one, or
     * one that only meant to rename the connection — must not thereby widen what the connection
     * can reach.
     */
    private static void applyBucketPath(S3ConnectionDto s3ConnectionDto, S3ConnectionEntity connection) {
        if (s3ConnectionDto.getBucketPath() == null) {
            return;
        }
        // Stored canonical, never as typed: this is the string every later request is checked
        // against, and `b/team` vs `b/team/` would decide access differently.
        String bucketPath = BucketPath.normalize(s3ConnectionDto.getBucketPath());
        // Checked after normalising, like a share's key prefix: the trailing slash is added here,
        // so a value that fitted as typed can still overflow the column.
        if (bucketPath.length() > BucketPath.MAX_LENGTH) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Bucket path is too long; it may be at most " + BucketPath.MAX_LENGTH
                            + " characters once a trailing slash is added");
        }
        connection.setBucketPath(bucketPath.isEmpty() ? null : bucketPath);
    }

    /** Blank is no region; anything else must be a plain region name, since it is signed for as given. */
    private static String chosenRegion(String region) {
        if (region.isBlank()) {
            return null;
        }
        return PlainRegion.of(region)
                .orElseThrow(() -> new InvalidConnectionFieldException(
                        REGION_FIELD, "InvalidRegion", "The region must be a region name such as us-east-1"));
    }

    /** AWS answers a region it does not have only with a host that never resolves. */
    private void requireKnownAwsRegion(String serviceEndpoint, String region) {
        if (region != null
                && s3ClientProvider.isAwsEndpoint(serviceEndpoint)
                && !S3ClientProvider.isAwsRegion(region)) {
            throw new InvalidConnectionFieldException(
                    REGION_FIELD, "UnknownRegion", "AWS has no region named " + region);
        }
    }

    /**
     * Not transactional, on purpose: the fallback below is a live {@code ListBuckets}, and holding
     * a pooled connection across an S3 round trip exhausts a five-connection pool at a handful of
     * concurrent callers. {@code getConnection} is a self-invocation, so its own annotation was
     * already bypassed here — the repository's transaction covers the SELECT and closes before the
     * network call.
     */
    public List<String> getConnectionBuckets(Long userId, UUID connectionId) {
        S3ConnectionEntity connection = getConnection(userId, connectionId);
        return getConnectionBuckets(connection);
    }

    /**
     * The buckets the caller can browse. For a recipient the grant is authoritative; only a
     * connection-wide share falls back to what the connection itself reaches.
     *
     * <p>Not transactional, for the same reason as the overload above — the fallback path can
     * reach S3.
     */
    public List<String> getAccessibleBuckets(ConnectionAccess access) {
        if (access.owner()) {
            return getConnectionBuckets(access.connection());
        }
        return access.grant()
                .grantedBuckets()
                .map(granted -> granted.stream().sorted().toList())
                .orElseGet(() -> getConnectionBuckets(access.connection()));
    }

    /**
     * Opens no transaction of its own (see the overload above for why); a region the listing
     * learns is saved by {@code ConnectionRegionHints}, after the caller's transaction commits
     * if it has one.
     */
    public List<String> getConnectionBuckets(S3ConnectionEntity connection) {
        // Guarded here rather than left to the credential chokepoint below: a scoped connection
        // answers out of its own scope and builds no client, so a non-S3 row carrying a bucket
        // path would otherwise list a bucket nothing on it can reach.
        ConnectorGuard.requireObjectStorage(connection);
        // A scoped connection has exactly one bucket and answers without asking S3 — not merely to
        // save the round trip, but because its credentials may have no ListBuckets at all, which is
        // why it is scoped.
        BucketPath scope = BucketPath.parse(connection.getBucketPath());
        if (scope.isScoped()) {
            return List.of(scope.bucket());
        }
        // The connection's own gateway, unscoped as the check above has just established, so the
        // region ListBuckets answers to is learned for this connection and kept.
        return s3Service.getBucketList(s3ClientProvider.getStorageGateway(connection, null));
    }

    @Transactional(readOnly = true)
    public ConnectionTestResult checkS3Connection(long userId, S3ConnectionDto s3ConnectionDto) {
        S3ConnectionEntity stored = s3ConnectionDto.getConnectionId() == null
                ? null
                : getConnection(userId, s3ConnectionDto.getConnectionId());
        // Its own guard: the secret can come from the request rather than the store, so this is
        // the one client built without passing through ConnectionSecrets.
        Connector connector = connectorUnderTest(s3ConnectionDto, stored);
        if (stored != null) {
            requireNotFederated(stored);
        }
        if (connector == Connector.AZURE) {
            return checkAzureConnection(s3ConnectionDto, stored);
        }
        // The probe builds its own client, so it asks the same field question the save path asks.
        // S3 by construction — the guard above refuses anything else. The secret is not asked
        // for: it may be the stored one rather than one in the request.
        requireFieldsOfConnector(s3ConnectionDto, Connector.S3);
        String secretKey = stored != null && !s3ConnectionDto.isNewSecretKey()
                ? connectionSecrets.secretKeyOf(stored)
                : s3ConnectionDto.getSecretKey();
        String accessKey = s3ConnectionDto.getAccessKey();
        String serviceEndpoint = s3ConnectionDto.getServiceEndpoint();
        // A single thread-safe gateway tests the connection and every bucket's CORS (§4.3-C).
        // Unscoped on purpose: a scoped gateway would refuse the very probe that validates the scope.
        String region = regionUnderTest(s3ConnectionDto, stored);
        requireKnownAwsRegion(serviceEndpoint, region);
        StorageGateway gateway = s3ClientProvider.createGeneralGateway(
                accessKey, secretKey, serviceEndpoint, region, roleUnderTest(s3ConnectionDto, stored));
        return probe(gateway, s3ConnectionDto, stored, connector);
    }

    private ConnectionTestResult checkAzureConnection(S3ConnectionDto s3ConnectionDto, S3ConnectionEntity stored) {
        requireFieldsOfConnector(s3ConnectionDto, Connector.AZURE);
        boolean storedSecret = stored != null && !s3ConnectionDto.isNewSecretKey();
        if (storedSecret) {
            s3ConnectionDto.setSecretKey(connectionSecrets.secretKeyOf(stored));
        } else {
            requirePresent(s3ConnectionDto.getSecretKey(), "An Azure connection needs a SAS token or an account key");
        }
        normaliseAzureFields(s3ConnectionDto);
        if (storedSecret) {
            requireTheAccountOfTheStoredSecret(s3ConnectionDto, stored);
        }
        requireAllowedEndpoint(s3ConnectionDto.getServiceEndpoint());
        StorageGateway gateway = s3ClientProvider.azureGateway(AzureAccount.of(
                s3ConnectionDto.getAccessKey(), s3ConnectionDto.getServiceEndpoint(), s3ConnectionDto.getSecretKey()));
        return probe(gateway, s3ConnectionDto, stored, Connector.AZURE);
    }

    private ConnectionTestResult probe(
            StorageGateway gateway, S3ConnectionDto s3ConnectionDto, S3ConnectionEntity stored, Connector connector) {
        // Canonical, not as typed: the probe has to ask about the prefix that will be stored, or
        // it validates a scope the connection will not have.
        BucketPath scope =
                BucketPath.parse(scopeUnderTest(s3ConnectionDto, stored)).canonical();
        return scope.isScoped() ? probeScope(gateway, scope) : listEveryBucket(gateway, connector);
    }

    /**
     * The connector the probe is about: the stored row's, and the request's only when there is no
     * stored row. The connector is decided at create and never moves, and a request cannot say it
     * names none — the field is initialised to S3 and a null in the body reads as S3 — so asking
     * the request first would probe a stored GitHub connection as though it were an S3 one.
     */
    private static Connector connectorUnderTest(S3ConnectionDto s3ConnectionDto, S3ConnectionEntity stored) {
        Connector connector = stored != null ? stored.getConnector() : s3ConnectionDto.getConnector();
        if (!ConnectorGuard.isObjectStorage(connector)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, ConnectorGuard.refusal(connector));
        }
        return Connector.orDefault(connector);
    }

    /**
     * The scope the request is about: the one it sends, or the stored one when it sends none —
     * the same reading {@link #applyBucketPath} gives an omitted field. Diverging would fail a
     * saved scoped connection on {@code ListBuckets}, the call its credentials most likely lack,
     * over a field the save would then have kept anyway.
     */
    private static String scopeUnderTest(S3ConnectionDto s3ConnectionDto, S3ConnectionEntity stored) {
        if (s3ConnectionDto.getBucketPath() != null) {
            return s3ConnectionDto.getBucketPath();
        }
        return stored == null ? null : stored.getBucketPath();
    }

    /** Per field, the value sent or else the stored one, as {@link #applyAssumeRole} reads the same body. */
    private AssumeRole roleUnderTest(S3ConnectionDto s3ConnectionDto, S3ConnectionEntity stored) {
        boolean assumeRole = Boolean.TRUE.equals(
                sentOrStored(s3ConnectionDto.getAssumeRole(), stored, S3ConnectionEntity::isAssumeRole));
        AssumeRole role = new AssumeRole(
                sentOrStored(s3ConnectionDto.getRoleArn(), stored, S3ConnectionEntity::getRoleArn),
                sentOrStored(s3ConnectionDto.getExternalId(), stored, S3ConnectionEntity::getExternalId),
                sentOrStored(s3ConnectionDto.getStsEndpoint(), stored, S3ConnectionEntity::getStsEndpoint),
                AssumeRole.sessionNameFor(stored));
        requireUsableRole(assumeRole, role.roleArn(), role.stsEndpoint(), s3ConnectionDto.getServiceEndpoint());
        return assumeRole ? role : null;
    }

    private static <T> T sentOrStored(T sent, S3ConnectionEntity stored, Function<S3ConnectionEntity, T> storedValue) {
        if (sent != null) {
            return sent;
        }
        return stored == null ? null : storedValue.apply(stored);
    }

    /** The region the request sends, or the stored one when it sends none, as {@link #scopeUnderTest} reads the scope. */
    private static String regionUnderTest(S3ConnectionDto s3ConnectionDto, S3ConnectionEntity stored) {
        if (s3ConnectionDto.getRegion() != null) {
            return chosenRegion(s3ConnectionDto.getRegion());
        }
        return stored == null ? null : stored.getRegion();
    }

    private ConnectionTestResult listEveryBucket(StorageGateway gateway, Connector connector) {
        try {
            List<BucketInfo> buckets = gateway.listBuckets();
            List<CorsOutcome> outcomes = corsOfEach(
                    connector,
                    buckets.stream().map(BucketInfo::name).toList(),
                    bucket -> corsService.checkCors(gateway, bucket));
            return ConnectionTestResult.unscoped(IntStream.range(0, buckets.size())
                    .mapToObj(i -> bucketOf(buckets.get(i), outcomes.get(i)))
                    .toList());
        } catch (StorageException ex) {
            rethrowWrongRegion(ex);
            if (ex.getFailedService() == StorageException.FailedService.STS) {
                return failureOf(ex, null);
            }
            return failureOf(ex, ex.isAccessDenied() ? LIST_BUCKETS_DENIED : null);
        }
    }

    private static Bucket bucketOf(BucketInfo bucket, CorsOutcome cors) {
        return Bucket.builder()
                .name(bucket.name())
                .creationDate(bucket.creationDate())
                .cors(cors.status().isCorsEffective())
                .corsStatus(cors.status())
                .corsError(cors.error())
                .build();
    }

    /**
     * The scoped listing is the probe, and {@code HeadBucket} only explains a refusal of it.
     *
     * <p>Not the other way round, though asking about the bucket first reads more natural:
     * {@code HeadBucket} carries no prefix, so a policy that grants {@code s3:ListBucket} under an
     * {@code s3:prefix} condition — the policy this whole feature exists to accommodate — denies
     * it while allowing the very listing the connection needs. Leading with the listing also
     * means the failing call answers with a body, so a wrong key reports
     * {@code InvalidAccessKeyId} rather than a bare 403 this would have to guess at.
     */
    private ConnectionTestResult probeScope(StorageGateway gateway, BucketPath scope) {
        try {
            gateway.listPage(scope.bucket(), scope.prefix(), null, 1, null);
            // The owner's form shows this beside "Scope verified", as the unscoped test does per bucket.
            return ConnectionTestResult.scoped(
                    scope.bucket(), scope.prefix(), corsService.checkCors(gateway, scope.bucket()));
        } catch (StorageException ex) {
            rethrowWrongRegion(ex);
            // AssumeRole runs inside this first call: what STS answered is never about the bucket.
            if (ex.getFailedService() == StorageException.FailedService.STS) {
                return failureOf(ex, null);
            }
            // A listing's refusal has a body, so a code-less 404 is not the bucket: a wrong endpoint.
            if (NO_SUCH_BUCKET.equals(ex.getErrorCode())) {
                return ConnectionTestResult.failure(NO_SUCH_BUCKET, BUCKET_PATH_FIELD);
            }
            if (!ex.isAccessDenied()) {
                return failureOf(ex, null);
            }
            return ConnectionTestResult.failure(explainDeniedListing(gateway, scope.bucket()), BUCKET_PATH_FIELD);
        }
    }

    /**
     * Whether a refused listing was refused at the bucket or only at the prefix — the distinction
     * that decides whether the user fixes the bucket name or the path after it.
     */
    private static String explainDeniedListing(StorageGateway gateway, String bucket) {
        try {
            gateway.headBucket(bucket);
            return PREFIX_FORBIDDEN;
        } catch (StorageException ex) {
            return ex.isNoSuchBucket() ? NO_SUCH_BUCKET : BUCKET_FORBIDDEN;
        }
    }

    /** RunPod refuses a wrong region as a 401, which would otherwise read as denied keys. */
    private static void rethrowWrongRegion(StorageException ex) {
        if (ex.getRegionMismatch() != null) {
            throw ex;
        }
    }

    /**
     * @param pathErrorCode the code the probe attributed to {@code bucketPath}, or null to fall
     *                      back to the provider's own code and the controller's field mapping.
     */
    private static ConnectionTestResult failureOf(StorageException ex, String pathErrorCode) {
        log.warn("S3 connection test failed: {}", ex.summary());
        if (pathErrorCode != null) {
            return ConnectionTestResult.failure(pathErrorCode, BUCKET_PATH_FIELD);
        }
        String errorCode = ex.getErrorCode();
        // AssumeRole runs inside the probe's first S3 call, so its failures arrive here.
        String stsField = RoleSessionOpener.fieldOf(ex);
        if (ex.getKind() == StorageException.Kind.SERVICE) {
            String code = errorCode == null ? STORAGE_REJECTED : errorCode;
            return ConnectionTestResult.failure(code, stsField, ex.providerError());
        }
        return ConnectionTestResult.failure(ex.noAnswerCode(), stsField);
    }
}
