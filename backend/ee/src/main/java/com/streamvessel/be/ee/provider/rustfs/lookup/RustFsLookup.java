package com.streamvessel.be.ee.provider.rustfs.lookup;

import com.streamvessel.be.ee.provider.BridgeSettings;
import com.streamvessel.be.ee.provider.federation.ProviderPolicyMissingException;
import com.streamvessel.be.ee.provider.lookup.ProviderGroup;
import com.streamvessel.be.ee.provider.lookup.ProviderLookupFailedException;
import com.streamvessel.be.ee.provider.lookup.ProviderUser;
import com.streamvessel.be.ee.provider.lookup.ProviderUserLookup;
import com.streamvessel.be.ee.provider.signer.ConditionalOnBridgeMode;
import com.streamvessel.be.ee.provider.signer.TokenPurpose;
import com.streamvessel.be.ee.provider.signer.WebIdentityTokenSigner;
import com.streamvessel.be.ee.service.TradedKeys;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.RenewingSession;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.storage.GuardedHttp;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.util.JsonNodes;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;
import software.amazon.awssdk.auth.credentials.AwsSessionCredentials;
import software.amazon.awssdk.http.ContentStreamProvider;
import software.amazon.awssdk.http.HttpExecuteRequest;
import software.amazon.awssdk.http.HttpExecuteResponse;
import software.amazon.awssdk.http.SdkHttpClient;
import software.amazon.awssdk.http.SdkHttpMethod;
import software.amazon.awssdk.http.SdkHttpRequest;
import software.amazon.awssdk.http.apache.ApacheHttpClient;
import software.amazon.awssdk.http.auth.aws.signer.AwsV4HttpSigner;
import software.amazon.awssdk.http.auth.spi.signer.SignedRequest;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Reads RustFS users and groups on RustFS's own admin API ({@code /rustfs/admin/v3}, SigV4, plain
 * JSON). It stores no key: it signs a token for Stream Vessel itself naming the read-only lookup policy
 * ({@code provider.bridge.lookup.policy}) and trades it at RustFS's STS through {@link TradedKeys},
 * as a user's keys are traded, so the trade goes only to {@code provider.storage-hosts}. The admin
 * client reaches those hosts on any address and every other host only on a public one. See
 * ee/docs/design-notes/provider-lookup.md.
 *
 * RustFS lists no root user and gives root no policy. When the install names root
 * ({@code provider.bridge.root.username}) and RustFS has no user by that name, the lookup reports it
 * as an enabled user holding {@code provider.bridge.root.policy}. A user RustFS has always wins, so
 * a setting that names one by mistake gives it nothing.
 */
@Component
@ConditionalOnBridgeMode
public class RustFsLookup implements ProviderUserLookup, AutoCloseable {

    /** The subject of the lookup's token: Stream Vessel itself, never a RustFS user. */
    public static final String LOOKUP_SUBJECT = "stream-vessel";

    private static final String ADMIN_PATH = "/rustfs/admin/v3";
    private static final Duration TIMEOUT = Duration.ofSeconds(10);
    private static final int MAX_BODY_BYTES = 4 * 1024 * 1024;
    /** Keys this close to expiry are replaced, so no call starts on keys about to lapse. */
    private static final Duration RENEW_BEFORE = Duration.ofMinutes(2);

    private final String endpoint;
    private final BridgeSettings.Root root;
    private final SdkHttpClient http;
    private final RenewingSession keys;
    private final AwsV4HttpSigner requestSigner = AwsV4HttpSigner.create();
    private final ObjectMapper json = new ObjectMapper();

    public RustFsLookup(
            BridgeSettings bridge,
            StorageEndpointPolicy endpointPolicy,
            WebIdentityTokenSigner tokenSigner,
            TradedKeys tradedKeys) {
        BridgeSettings.Lookup settings = bridge.lookup();
        this.endpoint = StringUtils.trimTrailingCharacter(settings.endpoint().trim(), '/');
        this.root = bridge.root();
        this.http = guardedClient(endpointPolicy).build();
        // RustFS's STS answers on the same address.
        this.keys = tradedKeys.session(
                new TradedKeys.Grant(endpoint, LOOKUP_SUBJECT, null),
                () -> tokenSigner
                        .sign(LOOKUP_SUBJECT, List.of(settings.policy()), TokenPurpose.LOOKUP)
                        .token(),
                RENEW_BEFORE,
                RustFsLookup::lookupFailure);
    }

    private static ApacheHttpClient.Builder guardedClient(StorageEndpointPolicy endpointPolicy) {
        return GuardedHttp.providerStorageClientBuilder(endpointPolicy)
                .connectionTimeout(TIMEOUT)
                .socketTimeout(TIMEOUT);
    }

    /**
     * The issuer of every bridge-mode {@code user_identities} row: RustFS's address, since a RustFS
     * username is unique only within one RustFS.
     */
    @Override
    public String identityIssuer() {
        return endpoint;
    }

    /** The user named {@code name}, or empty when RustFS has no such user, root included unless named. */
    @Override
    public Optional<ProviderUser> findUser(String name) {
        String what = "user " + name;
        Answer answer = get("/user-info", Map.of("accessKey", name), what);
        if (isNoSuchResource(answer)) {
            return root.isRoot(name)
                    ? Optional.of(new ProviderUser(name, true, List.of(root.policy()), List.of()))
                    : Optional.empty();
        }
        return Optional.of(user(name, object(answer, what)));
    }

    /** The group named {@code name}, or empty when RustFS has no such group. */
    @Override
    public Optional<ProviderGroup> findGroup(String name) {
        String what = "group " + name;
        Answer answer = get("/group", Map.of("group", name), what);
        if (isNoSuchResource(answer)) {
            return Optional.empty();
        }
        JsonNode description = object(answer, what);
        return Optional.of(
                new ProviderGroup(name, isEnabled(description), names(JsonNodes.text(description.path("policy")))));
    }

    /** The name of every user, without service accounts or temporary keys; root only when named. */
    @Override
    public Set<String> userNames() {
        String what = "the user list";
        Set<String> names =
                new HashSet<>(object(get("/list-users", Map.of(), what), what).propertyNames());
        if (root.signsIn()) {
            names.add(root.username());
        }
        return Set.copyOf(names);
    }

    private static ProviderUser user(String name, JsonNode info) {
        List<String> groups = info.path("memberOf")
                .valueStream()
                .map(JsonNodes::text)
                .filter(group -> group != null)
                .toList();
        return new ProviderUser(name, isEnabled(info), names(JsonNodes.text(info.path("policyName"))), groups);
    }

    private static boolean isEnabled(JsonNode info) {
        return "enabled".equals(JsonNodes.text(info.path("status")));
    }

    /** RustFS writes a user's or group's policies as one comma-separated name. */
    private static List<String> names(String commaSeparated) {
        return List.of(StringUtils.tokenizeToStringArray(commaSeparated, ","));
    }

    /** RustFS's own "no such user or group"; a 404 from a wrong path or a proxy is not one. */
    private static boolean isNoSuchResource(Answer answer) {
        return answer.status() == 404 && answer.text().contains("NoSuchResource");
    }

    /** RustFS's answer; the body stays bytes, since only an error needs it as text. */
    private record Answer(int status, byte[] body) {
        String text() {
            return new String(body, StandardCharsets.UTF_8);
        }
    }

    private static boolean isRefused(Answer answer) {
        return answer.status() == 401 || answer.status() == 403;
    }

    /** The answer's JSON object; an empty body or any other shape is a failed lookup, never "no users". */
    private JsonNode object(Answer answer, String what) {
        if (isRefused(answer)) {
            throw ProviderLookupFailedException.lookupRefused(what, answer.status(), answer.text());
        }
        JsonNode node = null;
        if (answer.status() == 200) {
            try {
                node = json.readTree(answer.body());
            } catch (JacksonException unreadable) {
                // Falls through to the failure below.
            }
        }
        if (node == null || !node.isObject()) {
            throw ProviderLookupFailedException.unexpected(what, answer.status(), answer.text());
        }
        return node;
    }

    /** One admin call. Keys RustFS refuses are traded anew once, in case they ended early. */
    private Answer get(String path, Map<String, String> query, String what) {
        AwsSessionCredentials used = keys.forRequest();
        Answer answer = send(path, query, what, used);
        if (isRefused(answer)) {
            this.keys.drop(used);
            answer = send(path, query, what, keys.forRequest());
        }
        return answer;
    }

    /** A failed trade as the lookup's own failure; a 5xx is RustFS failing, which retrying can help. */
    private static RuntimeException lookupFailure(RuntimeException refused) {
        String trading = "the lookup's token";
        if (refused instanceof StorageException storage) {
            if (storage.getKind() == StorageException.Kind.CLIENT) {
                return ProviderLookupFailedException.unreachable(trading, storage);
            }
            return storage.getStatusCode() >= 500
                    ? ProviderLookupFailedException.unexpected(trading, storage.getStatusCode(), storage.getMessage())
                    : ProviderLookupFailedException.lookupRefused(
                            trading, storage.getStatusCode(), storage.getMessage());
        }
        if (refused instanceof ProviderPolicyMissingException missing) {
            return ProviderLookupFailedException.lookupRefused(trading, 400, missing.getMessage());
        }
        return refused;
    }

    private Answer send(String path, Map<String, String> query, String what, AwsSessionCredentials signing) {
        SdkHttpRequest.Builder request =
                SdkHttpRequest.builder().method(SdkHttpMethod.GET).uri(URI.create(endpoint + ADMIN_PATH + path));
        query.forEach(request::putRawQueryParameter);
        SignedRequest signed = requestSigner.sign(sign -> sign.identity(signing)
                .request(request.build())
                .payload(ContentStreamProvider.fromByteArray(new byte[0]))
                .putProperty(AwsV4HttpSigner.SERVICE_SIGNING_NAME, "s3")
                .putProperty(AwsV4HttpSigner.REGION_NAME, S3ClientProvider.DEFAULT_REGION.id()));
        HttpExecuteResponse response;
        try {
            response = http.prepareRequest(HttpExecuteRequest.builder()
                            .request(signed.request())
                            .build())
                    .call();
        } catch (IOException | RuntimeException failed) {
            throw ProviderLookupFailedException.unreachable(what, failed);
        }
        int status = response.httpResponse().statusCode();
        return new Answer(status, body(response, status, what));
    }

    /** The body, at most {@link #MAX_BODY_BYTES}: the app's heap is small, and RustFS's lists are not. */
    private static byte[] body(HttpExecuteResponse response, int status, String what) {
        if (response.responseBody().isEmpty()) {
            return new byte[0];
        }
        try (InputStream body = response.responseBody().get()) {
            byte[] bytes = body.readNBytes(MAX_BODY_BYTES + 1);
            if (bytes.length > MAX_BODY_BYTES) {
                throw ProviderLookupFailedException.unexpected(
                        what, status, "a body over " + MAX_BODY_BYTES + " bytes");
            }
            return bytes;
        } catch (IOException failed) {
            throw ProviderLookupFailedException.unreachable(what, failed);
        }
    }

    @Override
    public void close() {
        http.close();
    }
}
