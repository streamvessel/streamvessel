package com.streamvessel.be.service;

import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.S3ClientProvider.ClientTimeouts;
import com.streamvessel.be.service.S3ClientProvider.ConnectionCredentials;
import com.streamvessel.be.service.S3ClientProvider.KeySource;
import com.streamvessel.be.service.storage.AwsServiceFailures;
import com.streamvessel.be.service.storage.Endpoints;
import com.streamvessel.be.service.storage.GuardedHttp;
import com.streamvessel.be.service.storage.StorageException;
import java.time.Clock;
import java.util.Locale;
import java.util.function.Supplier;
import java.util.function.UnaryOperator;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.AwsCredentials;
import software.amazon.awssdk.auth.credentials.AwsSessionCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.client.config.ClientOverrideConfiguration;
import software.amazon.awssdk.core.exception.SdkException;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.sts.StsClient;
import software.amazon.awssdk.services.sts.StsClientBuilder;
import software.amazon.awssdk.services.sts.model.AssumeRoleRequest;
import software.amazon.awssdk.services.sts.model.Credentials;

/**
 * Turns a connection's key pair into a role session; the only place STS is called. Keeps no cache:
 * whoever opens a session closes it.
 */
@Component
public class RoleSessionOpener {

    /** STS's {@code AccessDenied}: the trust policy refuses, or the key lacks {@code sts:AssumeRole}. */
    public static final String ASSUME_ROLE_DENIED = "AssumeRoleDenied";

    /** The ARN is not a role STS will parse. */
    public static final String INVALID_ROLE_ARN = "InvalidRoleArn";

    public static final String ROLE_ARN_FIELD = "roleArn";
    public static final String STS_ENDPOINT_FIELD = "stsEndpoint";

    /** Twice {@link RenewingSession#RENEWAL_WINDOW}, so a session signs for half its life before it renews. */
    private static final int SESSION_SECONDS = 3600;

    /** {@code sts.amazonaws.com}, or a regional {@code sts[-fips].<region>.amazonaws.com[.cn]}. */
    private static final Pattern AWS_STS_HOST =
            Pattern.compile("sts(?:-fips)?(?:\\.([a-z]{2}(?:-[a-z]+)+-\\d+))?\\.amazonaws\\.com(?:\\.cn)?");

    private final StorageEndpointPolicy endpointPolicy;
    private final Clock clock;

    @Autowired
    public RoleSessionOpener(StorageEndpointPolicy endpointPolicy, Clock clock) {
        this.endpointPolicy = endpointPolicy;
        this.clock = clock;
    }

    public RoleSessionOpener(StorageEndpointPolicy endpointPolicy) {
        this(endpointPolicy, Clock.systemUTC());
    }

    /**
     * Sessions of {@code role}, assumed with the stored key pair.
     *
     * @param stsRegion the region a role on a custom endpoint chose, which its STS signs for; null
     *     to sign for the storage's own region
     */
    public KeySource keysFor(String accessKey, String secretKey, AssumeRole role, String stsRegion) {
        return new RoleSessionKeys(accessKey, secretKey, role, stsRegion, this);
    }

    /** A {@link KeySource} equal for one key pair, role and STS region, so those share one session. */
    private record RoleSessionKeys(
            String accessKey, String secretKey, AssumeRole role, String stsRegion, RoleSessionOpener opener)
            implements KeySource {

        @Override
        public ConnectionCredentials open(Region signingRegion, ClientTimeouts timeouts, String storageEndpoint) {
            return opener.open(
                    AwsBasicCredentials.create(accessKey, secretKey),
                    role,
                    stsRegion != null ? Region.of(stsRegion) : signingRegion,
                    timeouts,
                    storageEndpoint);
        }

        @Override
        public String toString() {
            return "RoleSessionKeys[accessKey=%s, secretKey=REDACTED, role=%s, stsRegion=%s]"
                    .formatted(accessKey, role, stsRegion);
        }
    }

    /**
     * The connection form field an STS failure is about, or null: a role refusal names the role
     * ARN, an STS endpoint the user named that never answered names that endpoint, and a rejected
     * key pair is left to the storage failure's own mapping.
     */
    public static String fieldOf(StorageException failure) {
        if (failure.getFailedService() != StorageException.FailedService.STS) {
            return null;
        }
        if (failure.getKind() == StorageException.Kind.CLIENT) {
            return failure.isStsEndpointNamed() ? STS_ENDPOINT_FIELD : null;
        }
        String code = failure.getErrorCode();
        return ASSUME_ROLE_DENIED.equals(code) || INVALID_ROLE_ARN.equals(code) ? ROLE_ARN_FIELD : null;
    }

    /**
     * A session for {@code role}. Lazy: {@code AssumeRole} runs on the first signature, so an STS
     * failure surfaces as a {@link StorageException} where an S3 one would.
     *
     * @param storageEndpoint the connection's endpoint off AWS, where STS is asked when none is
     *     named; null on AWS
     */
    public ConnectionCredentials open(
            AwsBasicCredentials base, AssumeRole role, Region region, ClientTimeouts timeouts, String storageEndpoint) {
        StsTarget target = role.stsEndpoint() != null
                ? StsTarget.NAMED_STS_ENDPOINT
                : storageEndpoint != null ? StsTarget.STS_AT_STORAGE_ENDPOINT : StsTarget.AWS_STS;
        String endpoint = target == StsTarget.NAMED_STS_ENDPOINT ? role.stsEndpoint() : storageEndpoint;
        StsClient sts = stsClient(base, endpoint, stsRegion(endpoint, region), timeouts);
        AssumeRoleRequest request = AssumeRoleRequest.builder()
                .roleArn(role.roleArn())
                .roleSessionName(role.sessionName())
                .externalId(role.externalId())
                .durationSeconds(SESSION_SECONDS)
                .build();
        RenewingSession session = new RenewingSession(() -> assumeRole(sts, request), clock);
        return new ConnectionCredentials(
                () -> translated(session::forRequest, target), () -> translated(session::forLink, target), sts::close);
    }

    /** Where STS is called, which decides whose failure an unanswered call is. */
    enum StsTarget {
        NAMED_STS_ENDPOINT,
        /** Off AWS with none named; not reaching it is the storage's failure. */
        STS_AT_STORAGE_ENDPOINT,
        AWS_STS
    }

    /** The region STS signs for; see docs/design-notes/assume-role.md. */
    static Region stsRegion(String endpoint, Region region) {
        if (endpoint == null) {
            return S3ClientProvider.isCommercialAwsRegion(region.id()) ? Region.US_EAST_1 : region;
        }
        String host = Endpoints.toUri(endpoint).getHost();
        Matcher aws = AWS_STS_HOST.matcher(host == null ? "" : host.toLowerCase(Locale.ROOT));
        if (!aws.matches()) {
            return region;
        }
        if (aws.group(1) == null) {
            return Region.US_EAST_1;
        }
        // Never Region.of an unchecked string: it interns whatever it is given.
        return S3ClientProvider.isAwsRegion(aws.group(1)) ? Region.of(aws.group(1)) : region;
    }

    private static AwsSessionCredentials assumeRole(StsClient sts, AssumeRoleRequest request) {
        return sessionKeysOf(sts.assumeRole(request).credentials());
    }

    /** The session keys STS issued, in the form the SDK signs with; for any STS trade. */
    public static AwsSessionCredentials sessionKeysOf(Credentials issued) {
        return AwsSessionCredentials.builder()
                .accessKeyId(issued.accessKeyId())
                .secretAccessKey(issued.secretAccessKey())
                .sessionToken(issued.sessionToken())
                .expirationTime(issued.expiration())
                .build();
    }

    private StsClient stsClient(AwsBasicCredentials base, String endpoint, Region region, ClientTimeouts timeouts) {
        StsClientBuilder builder = StsClient.builder()
                .httpClientBuilder(GuardedHttp.clientBuilder(endpointPolicy))
                .region(region)
                .credentialsProvider(StaticCredentialsProvider.create(base))
                .overrideConfiguration(ClientOverrideConfiguration.builder()
                        .apiCallTimeout(timeouts.apiCallTimeout())
                        .apiCallAttemptTimeout(timeouts.apiCallAttemptTimeout())
                        .build());
        if (endpoint != null) {
            builder.endpointOverride(Endpoints.toUri(endpoint));
        }
        return builder.build();
    }

    private static AwsCredentials translated(Supplier<AwsCredentials> credentials, StsTarget target) {
        try {
            return credentials.get();
        } catch (SdkException refusal) {
            throw translate(refusal, target);
        }
    }

    static StorageException translate(SdkException e, StsTarget target) {
        return stsFailure(
                e,
                RoleSessionOpener::domainCode,
                target == StsTarget.NAMED_STS_ENDPOINT,
                target != StsTarget.STS_AT_STORAGE_ENDPOINT);
    }

    /**
     * An STS failure as a {@link StorageException}: a refusal keeps STS's status, throttling read as
     * the 429 it is; no answer keeps its cause.
     *
     * @param codeOf the code clients get for STS's own code
     * @param stsEndpointNamed whether the user named the STS endpoint, which makes it a form field
     * @param unansweredIsSts whether no answer is STS's failure rather than the storage's
     */
    public static StorageException stsFailure(
            SdkException e, UnaryOperator<String> codeOf, boolean stsEndpointNamed, boolean unansweredIsSts) {
        StorageException failure = AwsServiceFailures.toStorageException(e, codeOf);
        boolean answered = failure.getKind() == StorageException.Kind.SERVICE;
        return answered || unansweredIsSts ? failure.fromSts(stsEndpointNamed) : failure;
    }

    private static String domainCode(String stsCode) {
        if (stsCode == null) {
            return null;
        }
        return switch (stsCode) {
            case "AccessDenied", "AccessDeniedException" -> ASSUME_ROLE_DENIED;
            // externalId is checked against STS's rule up front, so ValidationError means the ARN.
            case "ValidationError", "MalformedPolicyDocument", "MalformedPolicyDocumentException" -> INVALID_ROLE_ARN;
            // The key pair was rejected; S3's spelling puts it on the access key field.
            case "InvalidClientTokenId" -> "InvalidAccessKeyId";
            default -> stsCode;
        };
    }
}
