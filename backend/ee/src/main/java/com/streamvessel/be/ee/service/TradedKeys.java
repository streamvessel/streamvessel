package com.streamvessel.be.ee.service;

import com.streamvessel.be.ee.ConditionalOnEnterprise;
import com.streamvessel.be.ee.provider.ProviderStorageFacts;
import com.streamvessel.be.ee.provider.federation.ProviderPolicyMissingException;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.RenewingSession;
import com.streamvessel.be.service.RoleSessionOpener;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.storage.Endpoints;
import com.streamvessel.be.service.storage.GuardedHttp;
import com.streamvessel.be.service.storage.StorageException;
import jakarta.annotation.PreDestroy;
import java.time.Clock;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;
import java.util.function.UnaryOperator;
import org.springframework.stereotype.Component;
import software.amazon.awssdk.auth.credentials.AnonymousCredentialsProvider;
import software.amazon.awssdk.auth.credentials.AwsSessionCredentials;
import software.amazon.awssdk.awscore.retry.AwsRetryStrategy;
import software.amazon.awssdk.core.exception.SdkException;
import software.amazon.awssdk.services.sts.StsClient;
import software.amazon.awssdk.services.sts.model.AssumeRoleWithWebIdentityRequest;

/**
 * Keys traded for a signed token at the provider's STS ({@code AssumeRoleWithWebIdentity}), and
 * sessions that renew them: a user's keys ({@link FederatedKeys}) and bridge mode's lookup keys
 * ({@code ProviderUserLookup}) both come from here. The call is unsigned, since the token is the
 * proof, and goes only to a host named in {@code provider.storage-hosts}. One STS client per endpoint. See
 * "Federated keys" in ee/docs/design-notes/federated-connections.md.
 */
@Component
@ConditionalOnEnterprise
public class TradedKeys {

    /**
     * What one trade asks for.
     *
     * @param endpoint the STS, which must be one of {@code provider.storage-hosts}
     * @param sessionName names the session in the provider's records
     * @param inlinePolicy narrows what the keys may do; null for the token's policies alone
     */
    public record Grant(String endpoint, String sessionName, String inlinePolicy) {}

    /** A trade answered again to callers with no usable keys, so they fail at once behind a dead STS. */
    private static final Duration FAILURE_PAUSE = Duration.ofSeconds(5);

    /** Each STS call: no SDK retries, since callers wait behind it, so a dead STS fails them after one timeout. */
    private static final Duration CALL_TIMEOUT = Duration.ofSeconds(10);

    /**
     * How long the keys of one trade last: the shortest STS issues, so a user the provider
     * disables loses access at most this long after their last trade.
     */
    public static final Duration KEY_LIFETIME = Duration.ofMinutes(15);

    /** STS requires a role ARN; the provider's storage reads the token's policies instead and ignores it. */
    private static final String ROLE_ARN = "arn:aws:iam::000000000000:role/stream-vessel";

    /**
     * The cap on every user trade: S3 actions only. It keeps a policy that also grants admin
     * actions off the admin API, and cannot add a right the token's policies lack.
     */
    public static final String S3_ONLY_POLICY = """
            {"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["s3:*"],"Resource":["arn:aws:s3:::*"]}]}""";

    /** Names a user's session in the provider's records, before their Stream Vessel id. */
    static final String USER_SESSION_PREFIX = "stream-vessel-user-";

    private final StorageEndpointPolicy endpointPolicy;
    private final Clock clock;
    private final ProviderStorageFacts storageFacts;
    private final Map<String, StsClient> clients = new ConcurrentHashMap<>();

    public TradedKeys(StorageEndpointPolicy endpointPolicy, Clock clock, ProviderStorageFacts storageFacts) {
        this.endpointPolicy = endpointPolicy;
        this.clock = clock;
        this.storageFacts = storageFacts;
    }

    /** What a user's trade asks for: their keys, capped at {@link #S3_ONLY_POLICY}. */
    public static Grant userGrant(String endpoint, long userId) {
        return new Grant(endpoint, USER_SESSION_PREFIX + userId, S3_ONLY_POLICY);
    }

    /**
     * Keys for {@code grant}, traded with a fresh token from {@code token} whenever they are due,
     * renewed with {@code renewalWindow} left.
     *
     * @param onRefusal sees every failed trade and returns what to throw, so a caller can map it to
     *     its own error or forget the session
     */
    public RenewingSession session(
            Grant grant, Supplier<String> token, Duration renewalWindow, UnaryOperator<RuntimeException> onRefusal) {
        return new RenewingSession(
                () -> {
                    try {
                        return trade(grant, token.get());
                    } catch (RuntimeException refused) {
                        throw onRefusal.apply(refused);
                    }
                },
                renewalWindow,
                FAILURE_PAUSE,
                clock);
    }

    /**
     * The keys {@code token} buys for {@code grant}, lasting {@link #KEY_LIFETIME}.
     *
     * @throws ProviderPolicyMissingException when the token names a policy the provider no longer has
     * @throws StorageException when the STS refuses the token otherwise, or never answers
     */
    public AwsSessionCredentials trade(Grant grant, String token) {
        AssumeRoleWithWebIdentityRequest request = AssumeRoleWithWebIdentityRequest.builder()
                .roleArn(ROLE_ARN)
                .roleSessionName(grant.sessionName())
                .webIdentityToken(token)
                .durationSeconds((int) KEY_LIFETIME.toSeconds())
                .policy(grant.inlinePolicy())
                .build();
        try {
            return RoleSessionOpener.sessionKeysOf(
                    stsAt(grant.endpoint()).assumeRoleWithWebIdentity(request).credentials());
        } catch (SdkException refused) {
            StorageException translated = translate(refused);
            if (storageFacts.namesAMissingPolicy(translated)) {
                throw new ProviderPolicyMissingException(
                        translated.providerError().message());
            }
            throw translated;
        }
    }

    private StsClient stsAt(String endpoint) {
        return clients.computeIfAbsent(endpoint, this::newClient);
    }

    private StsClient newClient(String endpoint) {
        return StsClient.builder()
                .httpClientBuilder(GuardedHttp.providerStorageOnlyClientBuilder(endpointPolicy)
                        .connectionTimeout(CALL_TIMEOUT)
                        .socketTimeout(CALL_TIMEOUT))
                .endpointOverride(Endpoints.toUri(endpoint))
                .region(S3ClientProvider.DEFAULT_REGION)
                .credentialsProvider(AnonymousCredentialsProvider.create())
                .overrideConfiguration(override ->
                        override.retryStrategy(AwsRetryStrategy.doNotRetry()).apiCallTimeout(CALL_TIMEOUT))
                .build();
    }

    /** A refusal keeps STS's status and code; no answer is a 502, as for any storage call. */
    static StorageException translate(SdkException e) {
        return RoleSessionOpener.stsFailure(e, code -> code, false, true);
    }

    @PreDestroy
    void close() {
        clients.values().forEach(StsClient::close);
        clients.clear();
    }
}
