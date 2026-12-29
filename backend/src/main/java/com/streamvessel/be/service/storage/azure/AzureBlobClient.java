package com.streamvessel.be.service.storage.azure;

import com.streamvessel.be.service.storage.StorageException;
import java.io.ByteArrayInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.SocketTimeoutException;
import java.time.Clock;
import java.time.Duration;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import software.amazon.awssdk.http.AbortableInputStream;
import software.amazon.awssdk.http.ExecutableHttpRequest;
import software.amazon.awssdk.http.HttpExecuteRequest;
import software.amazon.awssdk.http.HttpExecuteResponse;
import software.amazon.awssdk.http.SdkHttpClient;
import software.amazon.awssdk.http.SdkHttpFullRequest;
import software.amazon.awssdk.http.SdkHttpMethod;

/** Hand-written, because the Azure SDK would not go through {@code GuardedHttp}. */
public class AzureBlobClient {

    private static final DateTimeFormatter HTTP_DATE = DateTimeFormatter.RFC_1123_DATE_TIME.withZone(ZoneOffset.UTC);
    static final int MAX_LIST_RESULTS = 1000;
    private static final int ATTEMPTS = 3;
    private static final long BACKOFF_MILLIS = 200;

    /** More than the largest listing page and its metadata; a hostile endpoint could send without end. */
    private static final int MAX_XML_BYTES = 32 * 1024 * 1024;

    private static final int MAX_ERROR_BYTES = 64 * 1024;

    private final AzureAccount account;
    private final SdkHttpClient http;
    private final Duration callTimeout;
    private final Duration longCallTimeout;
    private final Clock clock;

    /** @param longCallTimeout for an {@link AzureRequest#slow} request */
    public AzureBlobClient(
            AzureAccount account, SdkHttpClient http, Duration callTimeout, Duration longCallTimeout, Clock clock) {
        this.account = account;
        this.http = http;
        this.callTimeout = callTimeout;
        this.longCallTimeout = longCallTimeout;
        this.clock = clock;
    }

    AzureAccount account() {
        return account;
    }

    Clock clock() {
        return clock;
    }

    AzureResponse run(AzureRequest request) {
        AzureResponse response = send(request);
        response.close();
        return response;
    }

    /** One page of a container's blobs. {@code include} names what Azure lists beside the current files. */
    Element listBlobs(
            String container, String prefix, String delimiter, String include, int maxResults, String marker) {
        requireAddressableFolder(prefix);
        return xml(AzureRequest.container("GET", container)
                .query("comp", "list")
                .query("prefix", blankToNull(prefix))
                .query("delimiter", blankToNull(delimiter))
                .query("include", include)
                .query("maxresults", String.valueOf(Math.clamp(maxResults, 1, MAX_LIST_RESULTS)))
                .query("marker", blankToNull(marker)));
    }

    /** The end of a prefix may be the start of a name, such as {@code ..rc}; its folders are whole. */
    private static void requireAddressableFolder(String prefix) {
        if (prefix != null) {
            int end = Math.max(prefix.lastIndexOf('/'), prefix.lastIndexOf('\\'));
            if (end >= 0 && AzureAccount.hasDotSegment(prefix.substring(0, end))) {
                throw AzureErrors.notAddressable(prefix);
            }
        }
    }

    static String blankToNull(String value) {
        return value == null || value.isEmpty() ? null : value;
    }

    Element xml(AzureRequest request) {
        try (AzureResponse response = send(request)) {
            return AzureXml.parse(readAtMost(response.body(), MAX_XML_BYTES)).getDocumentElement();
        } catch (IOException e) {
            throw AzureErrors.noAnswer(e);
        }
    }

    /** Retries while Azure is busy, unless the request has a body, which can be read only once. */
    AzureResponse send(AzureRequest request) {
        for (int attempt = 1; ; attempt++) {
            try {
                return sendOnce(request);
            } catch (StorageException e) {
                boolean busy = e.getStatusCode() == 500 || e.getStatusCode() == 503;
                if (!busy || request.body != null || attempt == ATTEMPTS) {
                    throw e;
                }
                pause(BACKOFF_MILLIS << (attempt - 1));
            }
        }
    }

    private AzureResponse sendOnce(AzureRequest request) {
        Duration limit = request.slow ? longCallTimeout : callTimeout;
        ExecutableHttpRequest exchange = http.prepareRequest(signed(request));
        AtomicBoolean expired = new AtomicBoolean();
        // Not a delayed task to cancel: a cancelled one keeps the whole request until its time is up.
        CompletableFuture<Void> answered = new CompletableFuture<>();
        if (!request.unbounded) {
            answered.orTimeout(limit.toMillis(), TimeUnit.MILLISECONDS).exceptionallyAsync(timedOut -> {
                expired.set(true);
                exchange.abort();
                return null;
            });
        }
        try {
            HttpExecuteResponse answer = exchange.call();
            AzureResponse response = new AzureResponse(
                    answer.httpResponse(), answer.responseBody().orElseGet(AzureResponse::noBody));
            if (response.http().isSuccessful()) {
                return response;
            }
            throw namingOwner(refusal(response));
        } catch (IOException e) {
            throw AzureErrors.noAnswer(expired.get() ? new SocketTimeoutException("No answer within " + limit) : e);
        } finally {
            answered.complete(null);
        }
    }

    StorageException namingOwner(StorageException refusal) {
        return refusal.namingOwner(List.of(account.name(), account.endpoint().getHost()));
    }

    private static StorageException refusal(AzureResponse response) {
        String code = response.header("x-ms-error-code");
        String message = null;
        try {
            Document error = AzureXml.parse(readAtMost(response.body(), MAX_ERROR_BYTES));
            code = code == null ? AzureXml.text(error.getDocumentElement(), "Code") : code;
            message = AzureXml.text(error.getDocumentElement(), "Message");
        } catch (IOException | StorageException noXmlBody) {
            // A HEAD's refusal has no body, and a proxy's is no XML: the status says what is known.
        } finally {
            response.body().abort();
        }
        return AzureErrors.refused(response.status(), code, message);
    }

    private HttpExecuteRequest signed(AzureRequest request) {
        Map<String, String> headers = new TreeMap<>(request.headers);
        headers.put("x-ms-version", AzureSignatures.VERSION);
        headers.put("x-ms-date", HTTP_DATE.format(clock.instant()));
        if (request.body != null || "PUT".equals(request.method)) {
            headers.put("content-length", String.valueOf(request.bodyLength));
            if (request.bodyLength > 0) {
                headers.putIfAbsent("content-type", "application/octet-stream");
            }
        }
        Map<String, String> query = new LinkedHashMap<>(request.query);
        String path = account.pathOf(request.container, request.blob);
        switch (account.credential()) {
            case AzureCredential.SasToken sas -> query.putAll(sas.parameters());
            case AzureCredential.AccountKey key ->
                headers.put(
                        "authorization",
                        AzureSignatures.sharedKey(account.name(), key, request.method, headers, path, query));
        }
        SdkHttpFullRequest.Builder signed = SdkHttpFullRequest.builder()
                .method(SdkHttpMethod.fromValue(request.method))
                .protocol(account.endpoint().getScheme())
                .host(account.endpoint().getHost())
                .encodedPath(path);
        if (account.endpoint().getPort() != -1) {
            signed.port(account.endpoint().getPort());
        }
        query.forEach(signed::putRawQueryParameter);
        headers.forEach(signed::putHeader);
        HttpExecuteRequest.Builder exchange = HttpExecuteRequest.builder().request(signed.build());
        if (request.body != null && request.bodyLength > 0) {
            exchange.contentStreamProvider(() -> new LeftOpen(request.body));
        }
        return exchange.build();
    }

    /** The HTTP client closes the body it sent; this one is its caller's to close. */
    private static final class LeftOpen extends FilterInputStream {
        LeftOpen(InputStream in) {
            super(in);
        }

        @Override
        public int read(byte[] buffer, int offset, int length) throws IOException {
            return in.read(buffer, offset, length);
        }

        @Override
        public void close() {}
    }

    private static InputStream readAtMost(AbortableInputStream body, int limit) throws IOException {
        byte[] bytes = body.readNBytes(limit + 1);
        if (bytes.length > limit) {
            body.abort();
            throw new IOException("The storage sent an answer of more than " + limit + " bytes");
        }
        return new ByteArrayInputStream(bytes);
    }

    static void pause(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw StorageException.client(false, "Interrupted while waiting for the storage", e);
        }
    }
}
