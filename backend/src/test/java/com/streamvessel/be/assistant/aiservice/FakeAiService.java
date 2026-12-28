package com.streamvessel.be.assistant.aiservice;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentLinkedDeque;

/** An AI service on loopback answering scripted replies, recording each request it got. */
public final class FakeAiService implements AutoCloseable {

    public record Reply(int status, String body, long delayMillis) {}

    public record Received(String method, String path, String query, Map<String, List<String>> headers, String body) {}

    private final HttpServer server;
    /** Each request on its own thread, so a slow reply holds up nothing; closing ends the slow ones. */
    private final java.util.concurrent.ExecutorService handlers =
            java.util.concurrent.Executors.newVirtualThreadPerTaskExecutor();

    private final ConcurrentLinkedDeque<Reply> replies = new ConcurrentLinkedDeque<>();
    public final List<Received> received = new ArrayList<>();

    public FakeAiService() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            synchronized (received) {
                received.add(new Received(
                        exchange.getRequestMethod(),
                        exchange.getRequestURI().getPath(),
                        exchange.getRequestURI().getRawQuery(),
                        exchange.getRequestHeaders(),
                        body));
            }
            Reply polled = replies.pollFirst();
            Reply reply = polled == null ? new Reply(500, "{}", 0) : polled;
            if (reply.delayMillis() > 0) {
                try {
                    Thread.sleep(reply.delayMillis());
                } catch (InterruptedException closed) {
                    Thread.currentThread().interrupt();
                    exchange.close();
                    return;
                }
            }
            byte[] bytes = reply.body().getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(reply.status(), bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        server.setExecutor(handlers);
        server.start();
    }

    public FakeAiService answering(int status, String body) {
        return answeringAfter(0, status, body);
    }

    public FakeAiService answeringAfter(long delayMillis, int status, String body) {
        replies.addLast(new Reply(status, body, delayMillis));
        return this;
    }

    public int requests() {
        synchronized (received) {
            return received.size();
        }
    }

    /** {@code http://localhost:port}, with {@code path} appended. */
    public URI url(String path) {
        return URI.create("http://localhost:" + server.getAddress().getPort() + path);
    }

    public List<Received> all() {
        synchronized (received) {
            return List.copyOf(received);
        }
    }

    public Received last() {
        synchronized (received) {
            return received.getLast();
        }
    }

    @Override
    public void close() {
        server.stop(0);
        handlers.shutdownNow();
    }
}
