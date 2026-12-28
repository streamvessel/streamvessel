package com.streamvessel.be.ee.provider.rustfs.pickup;

import com.streamvessel.be.ee.provider.BridgeSettings;
import com.streamvessel.be.ee.provider.pickup.ConsoleSession;
import com.streamvessel.be.ee.provider.pickup.PickupRefusedException;
import com.streamvessel.be.ee.provider.signer.ConditionalOnBridgeMode;
import com.streamvessel.be.security.SafeRedirect;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.storage.GuardedHttp;
import com.streamvessel.be.util.JsonNodes;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.time.Duration;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;
import software.amazon.awssdk.http.AbortableInputStream;
import software.amazon.awssdk.http.ContentStreamProvider;
import software.amazon.awssdk.http.HttpExecuteRequest;
import software.amazon.awssdk.http.HttpExecuteResponse;
import software.amazon.awssdk.http.SdkHttpClient;
import software.amazon.awssdk.http.SdkHttpMethod;
import software.amazon.awssdk.http.SdkHttpRequest;
import software.amazon.awssdk.http.auth.aws.signer.AwsV4HttpSigner;
import software.amazon.awssdk.http.auth.spi.signer.SignedRequest;
import software.amazon.awssdk.identity.spi.AwsSessionCredentialsIdentity;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Asks RustFS whose console session this is: one {@code GET /rustfs/admin/v3/account/info} signed
 * with the session's own keys, a call the console makes for every user. RustFS answers what kind of
 * keys they are ({@code identity_type}) and whose ({@code access_key}, the user's name; the temporary
 * key itself is {@code session_access_key}). Only temporary keys
 * ({@code sts}) pass: RustFS checks their session token, so the token's claims can be believed. The
 * keys are used for this one call and dropped.
 *
 * Nothing RustFS answers about the session is logged or put in a message: an error body can name
 * the access key.
 */
@Component
@ConditionalOnBridgeMode
public class ConsoleAccountLookup implements AutoCloseable {

    private static final String ACCOUNT_INFO_PATH = "/rustfs/admin/v3/account/info";

    /** RustFS's name for temporary keys, the only kind a console session has. */
    private static final String TEMPORARY_KEYS = "sts";

    private static final Duration TIMEOUT = Duration.ofSeconds(10);
    private static final int MAX_BODY_BYTES = 256 * 1024;

    private final String endpoint;
    private final SdkHttpClient http;
    private final AwsV4HttpSigner signer = AwsV4HttpSigner.create();
    private final ObjectMapper json = new ObjectMapper();

    public ConsoleAccountLookup(BridgeSettings bridge, StorageEndpointPolicy endpointPolicy) {
        // The RustFS the lookup key reads, which is also the issuer of every bridge-mode identity.
        this.endpoint =
                StringUtils.trimTrailingCharacter(bridge.lookup().endpoint().trim(), '/');
        this.http = GuardedHttp.providerStorageClientBuilder(endpointPolicy)
                .connectionTimeout(TIMEOUT)
                .socketTimeout(TIMEOUT)
                .build();
    }

    /**
     * @return the RustFS account the session belongs to, as RustFS names it
     * @throws PickupRefusedException {@code CONSOLE_SESSION_REFUSED} when RustFS refuses the session,
     *                                {@code PROVIDER_UNAVAILABLE} when it cannot be asked
     */
    public String accountOf(ConsoleSession session) {
        SignedRequest signed = signer.sign(signing -> signing.identity(AwsSessionCredentialsIdentity.create(
                        session.accessKeyId(), session.secretAccessKey(), session.sessionToken()))
                .request(SdkHttpRequest.builder()
                        .method(SdkHttpMethod.GET)
                        .uri(URI.create(endpoint + ACCOUNT_INFO_PATH))
                        .build())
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
            // The class only, so no message can carry a posted value.
            throw new PickupRefusedException(
                    PickupRefusedException.Refusal.PROVIDER_UNAVAILABLE,
                    "RustFS did not answer who the console session is: "
                            + failed.getClass().getSimpleName());
        }
        try {
            return accountIn(response);
        } finally {
            // Always, so a refused session never keeps a pooled connection.
            response.responseBody().ifPresent(AbortableInputStream::abort);
        }
    }

    private String accountIn(HttpExecuteResponse response) {
        int status = response.httpResponse().statusCode();
        if (status == 400 || status == 401 || status == 403) {
            throw new PickupRefusedException(
                    PickupRefusedException.Refusal.CONSOLE_SESSION_REFUSED,
                    "RustFS refused the console session with " + status);
        }
        if (status != 200) {
            throw unexpected(status);
        }
        JsonNode answer = body(response, status);
        String identityType = JsonNodes.text(answer.path("identity_type"));
        if (!TEMPORARY_KEYS.equals(identityType)) {
            // A service account's or a user's own keys: RustFS does not check a token sent with
            // them, so nothing else about such a request can be believed.
            throw new PickupRefusedException(
                    PickupRefusedException.Refusal.NOT_A_CONSOLE_SESSION,
                    "The keys are not temporary keys; RustFS calls them '"
                            + SafeRedirect.forLog(String.valueOf(identityType)) + "' (fields "
                            + answer.propertyNames() + ")");
        }
        String account = JsonNodes.text(answer.path("access_key"));
        if (account == null || account.isBlank()) {
            // The field names only: they name no key, and show which shape RustFS answered.
            throw new PickupRefusedException(
                    PickupRefusedException.Refusal.PROVIDER_UNAVAILABLE,
                    "RustFS answered who the console session is with no account name; its fields were "
                            + answer.propertyNames());
        }
        return account;
    }

    private JsonNode body(HttpExecuteResponse response, int status) {
        if (response.responseBody().isEmpty()) {
            throw unexpected(status);
        }
        try (InputStream body = response.responseBody().get()) {
            byte[] bytes = body.readNBytes(MAX_BODY_BYTES + 1);
            if (bytes.length > MAX_BODY_BYTES) {
                throw unexpected(status);
            }
            JsonNode node = json.readTree(bytes);
            if (!node.isObject()) {
                throw unexpected(status);
            }
            return node;
        } catch (IOException | JacksonException unreadable) {
            throw unexpected(status);
        }
    }

    private static PickupRefusedException unexpected(int status) {
        return new PickupRefusedException(
                PickupRefusedException.Refusal.PROVIDER_UNAVAILABLE,
                "RustFS answered who the console session is with " + status + " and no account name");
    }

    @Override
    public void close() {
        http.close();
    }
}
