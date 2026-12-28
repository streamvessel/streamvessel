package com.streamvessel.be.ee.integration.rustfs;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.ee.provider.signer.TokenPurpose;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.RenewingSession;
import com.streamvessel.be.service.RoleSessionOpener;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3ClientProvider.ClientTimeouts;
import com.streamvessel.be.service.S3ClientProvider.ConnectionCredentials;
import com.streamvessel.be.service.S3ClientProvider.KeySource;
import com.streamvessel.be.service.storage.StorageGateway;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Clock;
import java.time.Duration;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import software.amazon.awssdk.auth.credentials.AwsSessionCredentials;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.sts.StsClient;

/**
 * Links presigned with session keys, against a real RustFS. The keys come from a token the signer
 * signs, traded at RustFS's STS, and reach {@link S3ClientProvider} through a {@link KeySource}, the
 * way the federated connection will. RustFS must honour the session token a link
 * carries, and a link must not outlive the keys that signed it.
 */
class SessionKeyPresignIT extends AbstractBridgeModeIT {

    private static final String BUCKET = "session-presign";
    private static final String OTHER_BUCKET = "session-presign-other";

    /** The policy the token names, as RustFS names it. */
    private static final String TOKEN_POLICY = "session-presign-rw";

    private static final Duration KEY_LIFETIME = RustFsSupport.TRADED_KEY_LIFETIME;
    private static final Pattern EXPIRES = Pattern.compile("X-Amz-Expires=(\\d+)");

    private static final HttpClient HTTP = HttpClient.newHttpClient();

    private StorageGateway gateway;
    private S3Client rootS3;

    @BeforeAll
    void createBucketsAndPolicy() {
        rootS3 = RustFsSupport.rootS3(rustFs);
        rootS3.createBucket(create -> create.bucket(BUCKET));
        rootS3.createBucket(create -> create.bucket(OTHER_BUCKET));
        try (RustFsAdmin root = RustFsSupport.rootAdmin(rustFs)) {
            assertThat(root.addPolicy(TOKEN_POLICY, RustFsAdmin.bucketPolicy(BUCKET))
                            .status())
                    .isEqualTo(200);
        }
        S3ClientProvider provider =
                new S3ClientProvider(Mockito.mock(ConnectionSecrets.class), new StorageEndpointPolicy(true));
        gateway = provider.createGeneralGateway(
                new SignedTokenKeys("bob", TOKEN_POLICY), RustFsSupport.endpoint(rustFs), null);
    }

    @AfterAll
    void closeRootS3() {
        if (rootS3 != null) {
            rootS3.close();
        }
    }

    @Test
    void aPresignedGetCarriesTheSessionTokenAndRustFsHonoursIt() throws Exception {
        rootS3.putObject(put -> put.bucket(BUCKET).key("read.txt"), RequestBody.fromString("session read"));

        String url = gateway.presignGet(BUCKET, "read.txt", 60, null, null);

        assertThat(url).contains("X-Amz-Security-Token=");
        HttpResponse<String> response =
                HTTP.send(HttpRequest.newBuilder(URI.create(url)).GET().build(), HttpResponse.BodyHandlers.ofString());
        assertThat(response.statusCode()).as(response.body()).isEqualTo(200);
        assertThat(response.body()).isEqualTo("session read");
    }

    @Test
    void aPresignedPutWithTheSessionTokenStoresTheObject() throws Exception {
        String url = gateway.presignPut(BUCKET, "written.txt", 60);

        assertThat(url).contains("X-Amz-Security-Token=");
        HttpResponse<String> response = HTTP.send(
                HttpRequest.newBuilder(URI.create(url))
                        .PUT(HttpRequest.BodyPublishers.ofString("session write"))
                        .build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(response.statusCode()).as(response.body()).isEqualTo(200);
        assertThat(rootS3.getObjectAsBytes(get -> get.bucket(BUCKET).key("written.txt"))
                        .asUtf8String())
                .isEqualTo("session write");
    }

    @Test
    void aLinkDoesNotOutliveTheKeysThatSignedIt() {
        String url = gateway.presignGet(BUCKET, "read.txt", 60, null, null);

        assertThat(expiresSecondsOf(url)).isLessThanOrEqualTo(KEY_LIFETIME.toSeconds());
        assertThat(gateway.effectivePresignMinutes(60)).isLessThanOrEqualTo((int) KEY_LIFETIME.toMinutes());
    }

    @Test
    void aLinkCarriesOnlyTheRightsTheTokenNamed() throws Exception {
        rootS3.putObject(put -> put.bucket(OTHER_BUCKET).key("secret.txt"), RequestBody.fromString("not bob's"));

        String url = gateway.presignGet(OTHER_BUCKET, "secret.txt", 60, null, null);

        HttpResponse<String> response =
                HTTP.send(HttpRequest.newBuilder(URI.create(url)).GET().build(), HttpResponse.BodyHandlers.ofString());
        assertThat(response.statusCode()).isEqualTo(403);
        assertThat(response.body()).contains("AccessDenied");
    }

    @Test
    void aSignedCallUsesTheSessionKeysToo() {
        rootS3.putObject(put -> put.bucket(BUCKET).key("head.txt"), RequestBody.fromString("12345"));

        assertThat(gateway.getObjectMetadata(BUCKET, "head.txt").contentLength())
                .isEqualTo(5L);
    }

    private static long expiresSecondsOf(String url) {
        Matcher matcher = EXPIRES.matcher(url);
        assertThat(matcher.find()).as("no lifetime in %s", url).isTrue();
        return Long.parseLong(matcher.group(1));
    }

    /** One user's keys, traded for a token the signer signs naming one policy, renewed by a fresh trade. */
    private final class SignedTokenKeys implements KeySource {

        private final String subject;
        private final String policy;

        SignedTokenKeys(String subject, String policy) {
            this.subject = subject;
            this.policy = policy;
        }

        @Override
        public ConnectionCredentials open(Region signingRegion, ClientTimeouts timeouts, String storageEndpoint) {
            StsClient tradingSts = RustFsSupport.sts(rustFs);
            RenewingSession session = new RenewingSession(() -> trade(tradingSts), Clock.systemUTC());
            return new ConnectionCredentials(session::forRequest, session::forLink, tradingSts::close);
        }

        private AwsSessionCredentials trade(StsClient tradingSts) {
            String token = signer.sign(subject, List.of(policy), TokenPurpose.USER_REQUEST)
                    .token();
            return RoleSessionOpener.sessionKeysOf(tradingSts
                    .assumeRoleWithWebIdentity(RustFsSupport.tradeRequest(token))
                    .credentials());
        }
    }
}
