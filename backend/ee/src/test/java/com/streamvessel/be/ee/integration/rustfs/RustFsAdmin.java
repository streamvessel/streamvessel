package com.streamvessel.be.ee.integration.rustfs;

import com.nimbusds.jose.util.JSONObjectUtils;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.storage.GuardedHttp;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import software.amazon.awssdk.http.ContentStreamProvider;
import software.amazon.awssdk.http.HttpExecuteRequest;
import software.amazon.awssdk.http.HttpExecuteResponse;
import software.amazon.awssdk.http.SdkHttpClient;
import software.amazon.awssdk.http.SdkHttpMethod;
import software.amazon.awssdk.http.SdkHttpRequest;
import software.amazon.awssdk.http.auth.aws.signer.AwsV4HttpSigner;
import software.amazon.awssdk.http.auth.spi.signer.SignedRequest;
import software.amazon.awssdk.identity.spi.AwsCredentialsIdentity;

/**
 * RustFS's own admin API ({@code /rustfs/admin/v3}), signed with SigV4 as one account. That path takes
 * plain JSON; only the MinIO-compatible {@code /minio/admin} path wants madmin's encrypted bodies.
 * Fixtures use it as the root account; the lookup-only key's tests use it as that key, to see what
 * RustFS refuses.
 */
public final class RustFsAdmin implements AutoCloseable {

    /** The status and body of one admin call. */
    public record Answer(int status, String body) {}

    private static final String ADMIN_PATH = "/rustfs/admin/v3";

    private final String endpoint;
    private final AwsCredentialsIdentity account;
    private final SdkHttpClient http =
            GuardedHttp.clientBuilder(new StorageEndpointPolicy(true)).build();
    private final AwsV4HttpSigner signer = AwsV4HttpSigner.create();

    public RustFsAdmin(String endpoint, String accessKey, String secretKey) {
        this(endpoint, AwsCredentialsIdentity.create(accessKey, secretKey));
    }

    /** As {@code account}; a session identity signs with its session token too. */
    public RustFsAdmin(String endpoint, AwsCredentialsIdentity account) {
        this.endpoint = endpoint;
        this.account = account;
    }

    public Answer listUsers() {
        return call(SdkHttpMethod.GET, "/list-users", Map.of(), Map.of());
    }

    public Answer userInfo(String accessKey) {
        return call(SdkHttpMethod.GET, "/user-info", Map.of("accessKey", accessKey), Map.of());
    }

    public Answer listGroups() {
        return call(SdkHttpMethod.GET, "/groups", Map.of(), Map.of());
    }

    public Answer groupInfo(String group) {
        return call(SdkHttpMethod.GET, "/group", Map.of("group", group), Map.of());
    }

    public Answer addUser(String accessKey, String secretKey) {
        return call(
                SdkHttpMethod.PUT,
                "/add-user",
                Map.of("accessKey", accessKey),
                Map.of("secretKey", secretKey, "status", "enabled"));
    }

    public Answer removeUser(String accessKey) {
        return call(SdkHttpMethod.DELETE, "/remove-user", Map.of("accessKey", accessKey), Map.of());
    }

    public Answer setUserStatus(String accessKey, String status) {
        return call(SdkHttpMethod.PUT, "/set-user-status", Map.of("accessKey", accessKey, "status", status), Map.of());
    }

    /** {@code status} is {@code enabled} or {@code disabled}. */
    public Answer setGroupStatus(String group, String status) {
        return call(SdkHttpMethod.PUT, "/set-group-status", Map.of("group", group, "status", status), Map.of());
    }

    public Answer addPolicy(String name, String document) {
        return call(SdkHttpMethod.PUT, "/add-canned-policy", Map.of("name", name), document);
    }

    public Answer attachPolicyToUser(String policy, String user) {
        return attachPolicy(policy, user, false);
    }

    public Answer attachPolicyToGroup(String policy, String group) {
        return attachPolicy(policy, group, true);
    }

    /** Adds members to a group, creating the group if it has none yet. */
    public Answer addGroupMembers(String group, List<String> members) {
        return call(
                SdkHttpMethod.PUT,
                "/update-group-members",
                Map.of(),
                Map.of("group", group, "members", members, "groupStatus", "enabled", "isRemove", false));
    }

    /** The lookup policy: reads RustFS users and groups, nothing else. */
    public static final String LOOKUP_POLICY_DOCUMENT = """
            {"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":[
            "admin:ListUsers","admin:GetUser","admin:ListGroups","admin:GetGroup"]}]}""";

    /** A service account of {@code targetUser}, with the user's own rights. */
    public Answer addServiceAccount(String targetUser, String accessKey, String secretKey) {
        return call(
                SdkHttpMethod.PUT,
                "/add-service-accounts",
                Map.of(),
                Map.of("targetUser", targetUser, "accessKey", accessKey, "secretKey", secretKey));
    }

    /** Every S3 action on one bucket and its objects. */
    public static String bucketPolicy(String bucket) {
        return """
                {"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["s3:*"],
                "Resource":["arn:aws:s3:::%s","arn:aws:s3:::%s/*"]}]}""".formatted(bucket, bucket);
    }

    private Answer attachPolicy(String policy, String userOrGroup, boolean isGroup) {
        return call(
                SdkHttpMethod.PUT,
                "/set-user-or-group-policy",
                Map.of("policyName", policy, "userOrGroup", userOrGroup, "isGroup", String.valueOf(isGroup)),
                Map.of());
    }

    private Answer call(SdkHttpMethod method, String path, Map<String, String> query, Map<String, ?> body) {
        return call(method, path, query, body.isEmpty() ? "" : JSONObjectUtils.toJSONString(body));
    }

    private Answer call(SdkHttpMethod method, String path, Map<String, String> query, String body) {
        byte[] payload = body.getBytes(StandardCharsets.UTF_8);
        SdkHttpRequest.Builder request = SdkHttpRequest.builder()
                .method(method)
                .uri(URI.create(endpoint + ADMIN_PATH + path))
                .putHeader("Content-Type", "application/json");
        query.forEach(request::putRawQueryParameter);
        SignedRequest signed = signer.sign(signing -> signing.identity(account)
                .request(request.build())
                .payload(ContentStreamProvider.fromByteArray(payload))
                .putProperty(AwsV4HttpSigner.SERVICE_SIGNING_NAME, "s3")
                .putProperty(AwsV4HttpSigner.REGION_NAME, S3ClientProvider.DEFAULT_REGION.id()));
        try {
            HttpExecuteResponse response = http.prepareRequest(HttpExecuteRequest.builder()
                            .request(signed.request())
                            .contentStreamProvider(signed.payload().orElse(null))
                            .build())
                    .call();
            String answer = "";
            if (response.responseBody().isPresent()) {
                try (InputStream responseBody = response.responseBody().get()) {
                    answer = new String(responseBody.readAllBytes(), StandardCharsets.UTF_8);
                }
            }
            return new Answer(response.httpResponse().statusCode(), answer);
        } catch (IOException failed) {
            throw new UncheckedIOException(failed);
        }
    }

    @Override
    public void close() {
        http.close();
    }
}
