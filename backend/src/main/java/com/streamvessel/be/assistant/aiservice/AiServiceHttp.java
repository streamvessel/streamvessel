package com.streamvessel.be.assistant.aiservice;

import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.security.outbound.AiServiceEndpointPolicy;
import java.io.IOException;
import java.io.InputStream;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.apache.http.client.config.RequestConfig;
import org.apache.http.client.methods.HttpGet;
import org.apache.http.client.methods.HttpPost;
import org.apache.http.client.methods.HttpRequestBase;
import org.apache.http.config.RegistryBuilder;
import org.apache.http.conn.socket.ConnectionSocketFactory;
import org.apache.http.conn.socket.PlainConnectionSocketFactory;
import org.apache.http.conn.ssl.SSLConnectionSocketFactory;
import org.apache.http.entity.ByteArrayEntity;
import org.apache.http.entity.ContentType;
import org.apache.http.impl.client.CloseableHttpClient;
import org.apache.http.impl.client.HttpClients;
import org.apache.http.impl.conn.DefaultRoutePlanner;
import org.apache.http.impl.conn.DefaultSchemePortResolver;
import org.apache.http.impl.conn.PoolingHttpClientConnectionManager;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.stereotype.Component;

/**
 * The one HTTP client for AI services. It resolves through {@link AiServiceEndpointPolicy}, so it
 * connects only to public addresses; it uses no proxy, follows no redirect and retries nothing.
 * Through a proxy the proxy would resolve the host and the policy would never see it. A call is
 * aborted at its deadline ({@link AiServiceProperties#callDeadline}) however slowly the answer
 * trickles in, and at once when the run
 * that made it is cancelled.
 */
@Component
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
public class AiServiceHttp implements DisposableBean {

    static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(10);

    /** Far above any answer to one turn; the rest is not read. */
    static final int MAX_ANSWER_BYTES = 4 * 1024 * 1024;

    private final AiServiceEndpointPolicy policy;
    private final AiServiceProperties limits;
    private final CloseableHttpClient client;
    private final Map<Thread, HttpRequestBase> inFlight = new ConcurrentHashMap<>();
    /** Threads whose calls are cancelled until {@link #forgetCancel}: the one in flight and any later. */
    private final Set<Thread> cancelled = ConcurrentHashMap.newKeySet();

    private final ScheduledThreadPoolExecutor deadlines = deadlineTimer();

    public AiServiceHttp(AiServiceEndpointPolicy policy, AiServiceProperties limits) {
        this.policy = policy;
        this.limits = limits;
        PoolingHttpClientConnectionManager connections = new PoolingHttpClientConnectionManager(
                RegistryBuilder.<ConnectionSocketFactory>create()
                        .register("http", PlainConnectionSocketFactory.getSocketFactory())
                        .register("https", SSLConnectionSocketFactory.getSocketFactory())
                        .build(),
                null,
                null,
                policy.dnsResolver(),
                -1,
                TimeUnit.MILLISECONDS);
        connections.setMaxTotal(16);
        connections.setDefaultMaxPerRoute(4);
        this.client = HttpClients.custom()
                .setConnectionManager(connections)
                .setRoutePlanner(new DefaultRoutePlanner(DefaultSchemePortResolver.INSTANCE))
                .disableRedirectHandling()
                .disableAutomaticRetries()
                .disableCookieManagement()
                .setDefaultRequestConfig(RequestConfig.custom()
                        .setConnectTimeout((int) CONNECT_TIMEOUT.toMillis())
                        .setConnectionRequestTimeout((int) CONNECT_TIMEOUT.toMillis())
                        .setSocketTimeout((int) limits.answerTimeout().toMillis())
                        .build())
                .build();
    }

    /** What the AI service answered: its status and body, the body cut at {@link #MAX_ANSWER_BYTES}. */
    public record Answer(int status, String body) {}

    /** POSTs JSON. A URL the policy refuses, or no answer at all, is an {@link AiServiceException}. */
    public Answer postJson(URI url, Map<String, String> headers, byte[] json) {
        refuseUnlessAllowed(url);
        HttpPost post = new HttpPost(url);
        post.setEntity(new ByteArrayEntity(json, ContentType.APPLICATION_JSON));
        return execute(post, headers, limits.callDeadline());
    }

    /**
     * GETs JSON, with the same policy and size cap as {@link #postJson}, aborted at {@code deadline}:
     * a GET reads a list, which comes at once or not at all.
     */
    public Answer getJson(URI url, Map<String, String> headers, Duration deadline) {
        refuseUnlessAllowed(url);
        return execute(new HttpGet(url), headers, deadline);
    }

    private void refuseUnlessAllowed(URI url) {
        policy.refusal(url).ifPresent(reason -> {
            throw new AiServiceException(AiServiceErrorCode.AiServiceRefused, null, reason);
        });
    }

    private Answer execute(HttpRequestBase request, Map<String, String> headers, Duration deadlineAfter) {
        headers.forEach(request::setHeader);
        AtomicBoolean pastDeadline = new AtomicBoolean();
        ScheduledFuture<?> deadline = deadlines.schedule(
                () -> {
                    pastDeadline.set(true);
                    request.abort();
                },
                deadlineAfter.toMillis(),
                TimeUnit.MILLISECONDS);
        Thread caller = Thread.currentThread();
        inFlight.put(caller, request);
        // Registered first, then checked: a cancel either sees this request or is seen here.
        if (cancelled.contains(caller)) {
            request.abort();
        }
        try {
            return client.execute(request, response -> {
                String body = "";
                if (response.getEntity() != null) {
                    try (InputStream in = response.getEntity().getContent()) {
                        body = new String(in.readNBytes(MAX_ANSWER_BYTES), StandardCharsets.UTF_8);
                    }
                }
                return new Answer(response.getStatusLine().getStatusCode(), body);
            });
        } catch (AiServiceEndpointPolicy.RefusedHost e) {
            throw new AiServiceException(AiServiceErrorCode.AiServiceRefused, null, e.getMessage());
        } catch (IOException e) {
            // A list's deadline is its own (getJson); a model call's is the configured one.
            String reason = cancelled.contains(caller)
                    ? "Cancelled: a newer request took its place."
                    : pastDeadline.get()
                            ? "The AI service took longer than " + inWords(deadlineAfter) + " to answer."
                            : noAnswerReason(e, false, limits);
            throw new AiServiceException(AiServiceErrorCode.AiServiceUnavailable, null, reason);
        } finally {
            deadline.cancel(false);
            inFlight.remove(caller, request);
        }
    }

    /**
     * Why a call got no answer, in words the user can act on. The request is not streamed, so a
     * model sends nothing until its whole answer is ready: a read timeout means a long step, not a
     * dead service.
     */
    static String noAnswerReason(IOException failure, boolean pastDeadline, AiServiceProperties limits) {
        if (pastDeadline) {
            return "The AI service took longer than " + inWords(limits.callDeadline()) + " to answer.";
        }
        if (failure instanceof SocketTimeoutException) {
            return "The AI service sent nothing for " + inWords(limits.answerTimeout())
                    + ". A model that thinks at length can take that long on one step. Try again.";
        }
        return "The AI service did not answer: " + failure.getMessage();
    }

    /** "3 minutes", "1 minute" or "90 seconds". */
    static String inWords(Duration duration) {
        long seconds = duration.toSeconds();
        if (seconds % 60 != 0) {
            return seconds + (seconds == 1 ? " second" : " seconds");
        }
        long minutes = seconds / 60;
        return minutes + (minutes == 1 ? " minute" : " minutes");
    }

    /**
     * Removes a cancelled deadline at once: left queued until it fell due, each one would keep its
     * request, the whole conversation, in memory.
     */
    private static ScheduledThreadPoolExecutor deadlineTimer() {
        ScheduledThreadPoolExecutor timer = new ScheduledThreadPoolExecutor(1, task -> {
            Thread thread = new Thread(task, "ai-service-deadline");
            thread.setDaemon(true);
            return thread;
        });
        timer.setRemoveOnCancelPolicy(true);
        return timer;
    }

    /**
     * Cancels every call {@code caller} makes until {@link #forgetCancel}: the one it is waiting on,
     * and any it starts later, such as a list's next page, so a request cancelled before it reached
     * its call does not make one after all.
     */
    public void cancelCallsOf(Thread caller) {
        cancelled.add(caller);
        abortCallOf(caller);
    }

    /** Ends {@link #cancelCallsOf} for {@code caller}, whose request has finished. */
    public void forgetCancel(Thread caller) {
        cancelled.remove(caller);
    }

    /** Aborts the call {@code caller} is waiting on, if any: its run was cancelled. */
    public void abortCallOf(Thread caller) {
        HttpRequestBase request = inFlight.get(caller);
        if (request != null) {
            request.abort();
        }
    }

    @Override
    public void destroy() throws IOException {
        deadlines.shutdownNow();
        client.close();
    }
}
