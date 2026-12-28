package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.AssumeRole;
import com.streamvessel.be.service.RoleSessionOpener;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.storage.BucketInfo;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import org.junit.jupiter.api.Test;

/**
 * A role connection end to end against MiniStack, which serves STS beside S3: the real STS client
 * opens the session, and its failures arrive inside the S3 call that needed it.
 */
class AssumeRoleGatewayIT extends AbstractMiniStackGatewayIT {

    private static final String ROLE = "arn:aws:iam::000000000000:role/streamvessel-it";
    /** One per JVM, like the base class's gateway: its clients live as long as the container. */
    private static final S3ClientProvider PROVIDER = new S3ClientProvider(null, new StorageEndpointPolicy(true));

    private static StorageGateway onRole(AssumeRole role) {
        return PROVIDER.createGeneralGateway(
                MiniStackSupport.CONTAINER.getAccessKey(),
                MiniStackSupport.CONTAINER.getSecretKey(),
                MiniStackSupport.CONTAINER.getEndpoint(),
                null,
                role);
    }

    @Test
    void aRoleSessionReachesTheStorage() {
        freshBucket("assume-role-it");
        StorageGateway gateway =
                onRole(new AssumeRole(ROLE, null, MiniStackSupport.CONTAINER.getEndpoint(), "streamvessel-it"));

        assertThat(gateway.listBuckets()).extracting(BucketInfo::name).contains("assume-role-it");
    }

    /** With no STS endpoint, a custom endpoint is asked for STS itself, as MinIO serves it. */
    @Test
    void withNoStsEndpointTheStorageEndpointIsAsked() {
        freshBucket("assume-role-it-own");
        StorageGateway gateway = onRole(new AssumeRole(ROLE, null, null, "streamvessel-it"));

        assertThat(gateway.listBuckets()).extracting(BucketInfo::name).contains("assume-role-it-own");
    }

    /** Off AWS the SDK must send AssumeRole without an ARN, not refuse it locally. */
    @Test
    void aRoleWithoutAnArnIsSentToSts() {
        freshBucket("assume-role-it-no-arn");
        StorageGateway gateway =
                onRole(new AssumeRole(null, null, MiniStackSupport.CONTAINER.getEndpoint(), "streamvessel-it"));

        try {
            assertThat(gateway.listBuckets()).extracting(BucketInfo::name).contains("assume-role-it-no-arn");
        } catch (StorageException refusedBySts) {
            assertThat(refusedBySts.getKind()).isEqualTo(StorageException.Kind.SERVICE);
            assertThat(refusedBySts.getFailedService()).isEqualTo(StorageException.FailedService.STS);
        }
    }

    @Test
    void anStsEndpointThatNeverAnswersNamesTheStsEndpoint() throws IOException {
        String closed;
        try (ServerSocket socket = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            closed = "http://127.0.0.1:" + socket.getLocalPort();
        }
        StorageGateway gateway = onRole(new AssumeRole(ROLE, null, closed, "streamvessel-it"));

        assertThatThrownBy(gateway::listBuckets).isInstanceOfSatisfying(StorageException.class, e -> {
            assertThat(e.getKind()).isEqualTo(StorageException.Kind.CLIENT);
            assertThat(e.getFailedService()).isEqualTo(StorageException.FailedService.STS);
            assertThat(RoleSessionOpener.fieldOf(e)).isEqualTo("stsEndpoint");
        });
    }
}
