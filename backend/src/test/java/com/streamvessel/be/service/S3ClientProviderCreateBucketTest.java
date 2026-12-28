package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * The CreateBucket a custom-endpoint connection actually sends, through the client this provider
 * builds. A constraint the caller gives arrives as given. With none, nothing is added: the client is
 * built for us-east-1, which is the only reason the SDK's CreateBucketInterceptor adds no
 * LocationConstraint of its own, and a change to how the client is configured that broke this
 * would put an AWS region into every non-AWS provider's request.
 */
class S3ClientProviderCreateBucketTest {

    private final ConnectionSecrets secrets = mock(ConnectionSecrets.class);
    private final S3ClientProvider provider = new S3ClientProvider(secrets, new StorageEndpointPolicy(true));
    private final AtomicReference<String> requestLine = new AtomicReference<>();
    private final AtomicReference<String> body = new AtomicReference<>();
    private HttpServer server;

    @BeforeEach
    void startProvider() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            requestLine.set(
                    exchange.getRequestMethod() + " " + exchange.getRequestURI().getPath());
            body.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            exchange.sendResponseHeaders(200, -1);
            exchange.close();
        });
        server.start();
    }

    @AfterEach
    void stop() {
        server.stop(0);
        provider.shutdown();
    }

    private S3ConnectionEntity customEndpointConnection() {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setAccessKey("ak");
        connection.setServiceEndpoint("http://127.0.0.1:" + server.getAddress().getPort());
        when(secrets.secretKeyOf(connection)).thenReturn("sk");
        return connection;
    }

    /** An R2 location hint is no AWS region; it must reach the body as given, not be rewritten. */
    @Test
    void aCustomEndpointsCreateBucketCarriesAGivenConstraintUnchanged() {
        provider.getStorageGateway(customEndpointConnection(), null).createBucket("new-bucket", "wnam");

        assertThat(requestLine.get()).isEqualTo("PUT /new-bucket");
        assertThat(body.get()).contains("<LocationConstraint>wnam</LocationConstraint>");
    }

    @Test
    void aCustomEndpointsCreateBucketCarriesNoLocationConstraint() {
        provider.getStorageGateway(customEndpointConnection(), null).createBucket("new-bucket", null);

        assertThat(requestLine.get()).isEqualTo("PUT /new-bucket");
        assertThat(body.get()).doesNotContain("LocationConstraint");
    }
}
