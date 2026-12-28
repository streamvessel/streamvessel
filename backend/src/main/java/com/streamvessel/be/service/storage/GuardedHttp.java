package com.streamvessel.be.service.storage;

import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import java.io.IOException;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.apache.http.conn.ConnectTimeoutException;
import software.amazon.awssdk.http.AbortableInputStream;
import software.amazon.awssdk.http.ExecutableHttpRequest;
import software.amazon.awssdk.http.HttpExecuteRequest;
import software.amazon.awssdk.http.HttpExecuteResponse;
import software.amazon.awssdk.http.SdkHttpClient;
import software.amazon.awssdk.http.SdkHttpFullRequest;
import software.amazon.awssdk.http.SdkHttpMethod;
import software.amazon.awssdk.http.SdkHttpResponse;
import software.amazon.awssdk.http.apache.ApacheHttpClient;
import software.amazon.awssdk.http.apache.ProxyConfiguration;

/**
 * HTTP clients for a user's storage endpoint, which may connect only where {@link
 * StorageEndpointPolicy} allows. See {@code docs/design-notes/secrets-and-storage.md} ("Storage
 * endpoints").
 */
public final class GuardedHttp {

    private GuardedHttp() {}

    /**
     * Resolves through {@link StorageEndpointPolicy#dnsResolver()} and never uses a proxy: through
     * one, the proxy would resolve the user's host and the policy would never see it. Redirects and
     * automatic retries are off, as in every SDK Apache client.
     */
    public static ApacheHttpClient.Builder clientBuilder(StorageEndpointPolicy policy) {
        return ApacheHttpClient.builder()
                .dnsResolver(policy.dnsResolver())
                .proxyConfiguration(ProxyConfiguration.builder()
                        .useSystemPropertyValues(false)
                        .useEnvironmentVariableValues(false)
                        .build());
    }

    /**
     * For the dedicated install's own clients to the provider's hosts: those named in {@code
     * provider.storage-hosts} on any address, every other host only on a public one.
     */
    public static ApacheHttpClient.Builder providerStorageClientBuilder(StorageEndpointPolicy policy) {
        return clientBuilder(policy).dnsResolver(policy.providerStorageDnsResolver());
    }

    /** For the token trade: only the hosts named in {@code provider.storage-hosts}, on any address. */
    public static ApacheHttpClient.Builder providerStorageOnlyClientBuilder(StorageEndpointPolicy policy) {
        return clientBuilder(policy).dnsResolver(policy.providerStorageOnlyDnsResolver());
    }

    /** One unsigned GET's status and headers. A body is never read. */
    public static final class AnonymousGet implements AutoCloseable {

        /** Status and the first value of each header asked for, by the name it was asked by. */
        public record Answer(int status, Map<String, String> headers) {}

        private final SdkHttpClient httpClient;
        private final Duration timeout;

        public AnonymousGet(StorageEndpointPolicy policy, Duration timeout) {
            this.httpClient = clientBuilder(policy)
                    .connectionTimeout(timeout)
                    .socketTimeout(timeout)
                    .build();
            this.timeout = timeout;
        }

        /**
         * @throws SocketTimeoutException when the exchange, connect to response headers, outlives the
         *     timeout; the socket timeout alone bounds each read, so a host trickling headers would
         *     otherwise hold it open
         * @throws IOException for every other way the exchange fails, a refused host included
         */
        public Answer get(URI url, Map<String, String> requestHeaders, String... responseHeaders) throws IOException {
            SdkHttpFullRequest.Builder request =
                    SdkHttpFullRequest.builder().uri(url).method(SdkHttpMethod.GET);
            requestHeaders.forEach(request::putHeader);
            ExecutableHttpRequest exchange = httpClient.prepareRequest(
                    HttpExecuteRequest.builder().request(request.build()).build());
            AtomicBoolean expired = new AtomicBoolean();
            CompletableFuture<Void> deadline = CompletableFuture.runAsync(
                    () -> {
                        expired.set(true);
                        exchange.abort();
                    },
                    CompletableFuture.delayedExecutor(timeout.toMillis(), TimeUnit.MILLISECONDS));
            try {
                HttpExecuteResponse response = exchange.call();
                // Aborted, not closed: closing drains the rest of the body to reuse the connection.
                response.responseBody().ifPresent(AbortableInputStream::abort);
                SdkHttpResponse answer = response.httpResponse();
                Map<String, String> headers = new HashMap<>();
                for (String name : responseHeaders) {
                    Optional<String> value = answer.firstMatchingHeader(name);
                    value.ifPresent(v -> headers.put(name, v));
                }
                return new Answer(answer.statusCode(), headers);
            } catch (ConnectTimeoutException timedOut) {
                throw new SocketTimeoutException(timedOut.getMessage());
            } catch (IOException | RuntimeException failed) {
                if (expired.get()) {
                    throw new SocketTimeoutException("No answer within " + timeout);
                }
                throw failed instanceof IOException io ? io : new IOException(failed);
            } finally {
                deadline.cancel(false);
            }
        }

        @Override
        public void close() {
            httpClient.close();
        }
    }
}
