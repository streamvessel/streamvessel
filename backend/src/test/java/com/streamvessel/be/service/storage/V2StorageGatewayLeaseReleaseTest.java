package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.io.ByteArrayInputStream;
import java.util.function.Consumer;
import java.util.function.Function;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.ResponseInputStream;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectResponse;
import software.amazon.awssdk.services.s3.model.HeadBucketRequest;
import software.amazon.awssdk.services.s3.model.S3Exception;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

/**
 * {@code S3ClientProvider}'s cache only closes an entry once every lease on it has released
 * — these pin that {@link V2StorageGateway} always releases the lease it takes,
 * on the ordinary success path, when a call throws, and — the one case a lease outlives its own
 * call — once a caller closes the streamed read it was handed. Simulated with a hand-rolled
 * reference-counted stand-in for the real cache, since that is what {@link ClientLeaser} is a seam
 * for.
 */
class V2StorageGatewayLeaseReleaseTest {

    /** Stands in for one {@code S3ClientProvider.ClientBundle} entry: closes only once evicted
     *  and every lease on it has released, exactly the contract a real cache eviction relies on. */
    private static final class RefCountedResource implements AutoCloseable {
        private int refCount;
        private boolean evicted;
        private boolean closed;

        synchronized LeasedClient lease(S3Client client, Function<String, S3Presigner> presigners) {
            refCount++;
            return new LeasedClient() {
                @Override
                public S3Client client() {
                    return client;
                }

                @Override
                public Function<String, S3Presigner> presigners() {
                    return presigners;
                }

                @Override
                public int maxPresignMinutes() {
                    return Integer.MAX_VALUE;
                }

                @Override
                public void close() {
                    release();
                }
            };
        }

        private synchronized void release() {
            refCount--;
            closeIfDoomedAndUnused();
        }

        /** Simulates the cache deciding this entry lost the LRU race. */
        synchronized void evict() {
            evicted = true;
            closeIfDoomedAndUnused();
        }

        private void closeIfDoomedAndUnused() {
            if (evicted && refCount == 0 && !closed) {
                close();
            }
        }

        @Override
        public synchronized void close() {
            closed = true;
        }

        synchronized boolean isClosed() {
            return closed;
        }
    }

    @Test
    void aSuccessfulCallReleasesItsLease() {
        S3Client s3 = mock(S3Client.class);
        RefCountedResource resource = new RefCountedResource();
        ClientLeaser leaser = () -> resource.lease(s3, bucket -> null);
        V2StorageGateway gateway = new V2StorageGateway(leaser, null);

        gateway.headBucket("bucket");
        resource.evict();

        assertThat(resource.isClosed())
                .as("a call that returns normally must still release its lease")
                .isTrue();
    }

    @Test
    void aCallThatThrowsStillReleasesItsLease() {
        S3Client s3 = mock(S3Client.class);
        @SuppressWarnings("unchecked")
        Consumer<HeadBucketRequest.Builder> any = any(Consumer.class);
        when(s3.headBucket(any))
                .thenThrow(S3Exception.builder().message("boom").statusCode(500).build());
        RefCountedResource resource = new RefCountedResource();
        ClientLeaser leaser = () -> resource.lease(s3, bucket -> null);
        V2StorageGateway gateway = new V2StorageGateway(leaser, null);

        assertThatThrownBy(() -> gateway.headBucket("bucket")).isInstanceOf(StorageException.class);
        resource.evict();

        assertThat(resource.isClosed())
                .as("translated()'s try-with-resources must release the lease even when the call throws")
                .isTrue();
    }

    @Test
    void closingAStreamedReadReleasesItsLeaseOnlyThen() throws Exception {
        S3Client s3 = mock(S3Client.class);
        ResponseInputStream<GetObjectResponse> stream = new ResponseInputStream<>(
                GetObjectResponse.builder().contentLength(3L).build(), new ByteArrayInputStream(new byte[] {1, 2, 3}));
        when(s3.getObject(any(GetObjectRequest.class))).thenReturn(stream);
        RefCountedResource resource = new RefCountedResource();
        ClientLeaser leaser = () -> resource.lease(s3, bucket -> null);
        V2StorageGateway gateway = new V2StorageGateway(leaser, null);

        StoredObjectContent content = gateway.getObject("bucket", "key");
        resource.evict();
        assertThat(resource.isClosed())
                .as("a streamed read's lease must survive past the initiating call, while the body is unread")
                .isFalse();

        content.close();

        assertThat(resource.isClosed())
                .as("closing the content the caller was handed must release the lease behind it")
                .isTrue();
    }
}
