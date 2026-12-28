package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.StorageGateway;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.List;
import software.amazon.awssdk.services.s3.S3Client;

/** Gateway-level tests against MiniStack — no Spring context, no Postgres. */
public abstract class AbstractMiniStackGatewayIT {

    protected S3Client adminS3() {
        return MiniStackTestConfiguration.adminClient();
    }

    protected void freshBucket(String bucket) {
        S3TestFixtures.freshBucket(adminS3(), bucket);
    }

    /**
     * Built through the production path rather than by hand. A hand-rolled S3Client misses the
     * checksum settings S3ClientProvider sets deliberately (v2 defaults to trailer/CRC32
     * checksums, which MinIO-family backends reject) and would drift from production behaviour.
     * On a key pair, createGeneralGateway touches neither collaborator, so nulls are safe here.
     *
     * <p>One per JVM, like {@link MiniStackTestConfiguration#adminClient()} and the container: the
     * gateway holds an S3 client, and a fresh one per call meant a fresh HTTP connection pool per
     * call.
     */
    protected StorageGateway gateway() {
        return Holder.GATEWAY;
    }

    /** The whole presigned upload: create, PUT one part straight at the backend, complete. */
    protected void createThroughMultipart(String bucket, String key, ObjectAttributes attributes) throws Exception {
        String uploadId = gateway().createMultipartUpload(bucket, key, attributes);
        gateway().completeMultipartUpload(bucket, key, uploadId, List.of(uploadPart(bucket, key, uploadId, new byte[] {
            1, 2, 3
        })));
    }

    private MultipartPart uploadPart(String bucket, String key, String uploadId, byte[] body) throws Exception {
        String url = gateway().presignUploadPart(bucket, key, uploadId, 1, 60);
        HttpResponse<Void> response = HTTP.send(
                HttpRequest.newBuilder(URI.create(url))
                        .header("Content-Type", "application/octet-stream")
                        .PUT(HttpRequest.BodyPublishers.ofByteArray(body))
                        .build(),
                HttpResponse.BodyHandlers.discarding());
        assertThat(response.statusCode()).isEqualTo(200);
        return new MultipartPart(1, response.headers().firstValue("ETag").orElseThrow());
    }

    /** One per JVM, like the gateway: a fresh client per call is a fresh connection pool per call. */
    private static final HttpClient HTTP = HttpClient.newHttpClient();

    private static final class Holder {
        private static final StorageGateway GATEWAY = new S3ClientProvider(null, new StorageEndpointPolicy(true))
                .createGeneralGateway(
                        MiniStackSupport.CONTAINER.getAccessKey(),
                        MiniStackSupport.CONTAINER.getSecretKey(),
                        MiniStackSupport.CONTAINER.getEndpoint(),
                        null,
                        null);
    }
}
