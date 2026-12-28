package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;

import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.interceptor.Context;
import software.amazon.awssdk.core.interceptor.ExecutionAttributes;
import software.amazon.awssdk.core.interceptor.ExecutionInterceptor;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;

/**
 * What {@code CreateBucket} puts on the wire, read just before transmission by a real client, so
 * the SDK's own {@code CreateBucketInterceptor} has already run. That interceptor fills a missing
 * {@code LocationConstraint} from the client's region unless the region is us-east-1. A custom
 * endpoint's client is always built for us-east-1, so a bucket created there carries no constraint
 * a non-AWS provider might refuse. These pin the SDK's half; {@code
 * S3ClientProviderCreateBucketTest} pins the client the app actually builds.
 */
class V2StorageGatewayCreateBucketTest {

    private static final String BUCKET = "new-bucket";

    /** Stops the request at the last moment, so nothing is dialled. */
    private static final class Aborted extends RuntimeException {}

    private static String bodySentBy(Region region, URI endpoint, String locationConstraint) {
        AtomicReference<String> body = new AtomicReference<>();
        ExecutionInterceptor capture = new ExecutionInterceptor() {
            @Override
            public void beforeTransmission(Context.BeforeTransmission context, ExecutionAttributes attributes) {
                body.set(context.requestBody()
                        .map(requestBody -> {
                            try (InputStream in =
                                    requestBody.contentStreamProvider().newStream()) {
                                return new String(in.readAllBytes(), StandardCharsets.UTF_8);
                            } catch (IOException e) {
                                throw new UncheckedIOException(e);
                            }
                        })
                        .orElse(""));
                throw new Aborted();
            }
        };
        var builder = S3Client.builder()
                .httpClientBuilder(GuardedHttp.clientBuilder(new StorageEndpointPolicy(true)))
                .credentialsProvider(StaticCredentialsProvider.create(AwsBasicCredentials.create("ak", "sk")))
                .region(region)
                .overrideConfiguration(o -> o.addExecutionInterceptor(capture));
        if (endpoint != null) {
            builder.endpointOverride(endpoint).forcePathStyle(true);
        }
        try (S3Client client = builder.build()) {
            V2StorageGateway gateway = new V2StorageGateway(client, bucket -> null);
            Throwable thrown = catchThrowable(() -> gateway.createBucket(BUCKET, locationConstraint));
            assertThat(thrown).isNotNull();
            assertThat(body.get()).as("the request reached transmission").isNotNull();
        }
        return body.get();
    }

    @Test
    void aCustomEndpointClientSendsNoConstraintWhenNoneIsGiven() {
        String body = bodySentBy(Region.US_EAST_1, URI.create("https://s3.storage.test"), null);

        assertThat(body).doesNotContain("LocationConstraint");
    }

    @Test
    void anAwsUsEast1ClientSendsNoConstraintWhenNoneIsGiven() {
        String body = bodySentBy(Region.US_EAST_1, null, null);

        assertThat(body).doesNotContain("LocationConstraint");
    }

    @Test
    void aGivenConstraintIsSentAsIs() {
        String body = bodySentBy(Region.EU_WEST_2, null, "eu-west-2");

        assertThat(body).contains("<LocationConstraint>eu-west-2</LocationConstraint>");
    }

    /** Why the service sends the constraint itself rather than leaning on this: it is the SDK's
     *  habit, not a contract, and it would put a region into a custom endpoint's request. */
    @Test
    void anAwsClientOutsideUsEast1FillsAMissingConstraintFromItsOwnRegion() {
        String body = bodySentBy(Region.EU_WEST_2, null, null);

        assertThat(body).contains("<LocationConstraint>eu-west-2</LocationConstraint>");
    }
}
