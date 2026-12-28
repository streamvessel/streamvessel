package com.streamvessel.be.mcp.tool;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.mcp.McpTestProperties;
import com.streamvessel.be.mcp.dto.McpObjectContent;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.util.Arrays;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * "Abort rather than close" is a claim about bytes on the wire, so no mock can settle it: closing a
 * live SDK stream drains the unread remainder, turning a 256KB sample into a whole-object transfer.
 * Both run the real gateway against a local backend that counts the bytes it manages to write.
 */
class ObjectReaderAbortTest {

    private static final int MAX_BYTES = 256 * 1024;
    private static final int LINE_LENGTH = 64;
    private static final int CHUNK = 64 * 1024;
    private static final long OBJECT_SIZE = 64L * 1024 * 1024;

    private final AtomicLong bytesWritten = new AtomicLong();
    private final CountDownLatch served = new CountDownLatch(1);
    private final S3Service s3Service = mock(S3Service.class);
    private final ObjectReader reader = new ObjectReader(s3Service, McpTestProperties.readMaxBytes(MAX_BYTES));

    private HttpServer server;
    private StorageGateway gateway;

    @BeforeEach
    void startBackend() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            try {
                exchange.getResponseHeaders().set("Content-Type", "text/plain");
                exchange.sendResponseHeaders(200, OBJECT_SIZE);
                try (OutputStream body = exchange.getResponseBody()) {
                    for (long sent = 0; sent < OBJECT_SIZE; sent += CHUNK) {
                        body.write(lines());
                        bytesWritten.addAndGet(CHUNK);
                    }
                }
            } catch (IOException aborted) {
                // the client dropped the connection mid-body — which is the measurement
            } finally {
                exchange.close();
                served.countDown();
            }
        });
        server.start();
        gateway = new S3ClientProvider(null, new StorageEndpointPolicy(true))
                .createGeneralGateway(
                        "test-key",
                        "test-secret",
                        "http://127.0.0.1:" + server.getAddress().getPort(),
                        null,
                        null);
        when(s3Service.getObjectMetadata(any(), any(), any()))
                .thenReturn(new ObjectMeta(
                        Map.of("Content-Type", "text/plain", "Content-Length", OBJECT_SIZE), Map.of(), null));
    }

    @AfterEach
    void stopBackend() {
        server.stop(0);
    }

    @Test
    void aHeadSampleOfAHugeObjectDoesNotTransferTheWholeBody() throws Exception {
        McpObjectContent result = reader.read(gateway, "bucket", "big.log", ReadOptions.head(3));

        assertThat(result.content().lines()).hasSize(3);
        assertThat(result.truncated()).isTrue();
        assertThat(served.await(30, TimeUnit.SECONDS)).isTrue();
        assertThat(bytesWritten.get())
                .as("sampled %d bytes of a %d byte object", MAX_BYTES, OBJECT_SIZE)
                .isLessThan(OBJECT_SIZE / 2);
    }

    /**
     * Control for the test above: the same early stop, released with {@code close()}. Without it,
     * a backend that never got to write much would make that assertion pass for free.
     */
    @Test
    void closingTheSameEarlyReadDrainsTheWholeBodyInstead() throws Exception {
        StoredObjectContent content = gateway.getObject("bucket", "big.log");
        content.content().readNBytes(MAX_BYTES);
        content.close();

        assertThat(served.await(30, TimeUnit.SECONDS)).isTrue();
        assertThat(bytesWritten.get()).isEqualTo(OBJECT_SIZE);
    }

    private static byte[] lines() {
        byte[] chunk = new byte[CHUNK];
        Arrays.fill(chunk, (byte) 'x');
        for (int i = LINE_LENGTH - 1; i < chunk.length; i += LINE_LENGTH) {
            chunk[i] = '\n';
        }
        return chunk;
    }
}
