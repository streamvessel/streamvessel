package com.streamvessel.be.security.outbound;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Predicate;
import java.util.regex.Pattern;
import javax.net.ssl.SNIHostName;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * The part {@link GuardedHttpsGet} and {@link GuardedHttpsPost} share: one HTTPS exchange with a
 * host someone outside this deployment named, made so that it reaches only the addresses allowed.
 *
 * The host is resolved here, every address it resolves to must be allowed (public, by default:
 * {@link PublicAddresses}), and the connection is made to one of those same addresses, so a DNS
 * answer that changes between the check and the connect (rebinding) cannot move the request
 * inward. That is why this is a socket and not java.net.http.HttpClient, which resolves on its own
 * and offers no way to pin the address it connects to. TLS still verifies the certificate against
 * the host name, through SNI and HTTPS endpoint identification, as any client would. The whole
 * exchange, resolution included, is capped in time, and the number of exchanges not yet finished
 * is capped too.
 */
public final class GuardedHttps {

    /** A request a guard would not make, or an answer it would not accept. Never retried. */
    public static class Refused extends Exception {
        public Refused(String reason) {
            super(reason);
        }

        Refused(String reason, Throwable cause) {
            super(reason, cause);
        }
    }

    /**
     * Not attempted, for a reason of the guard's own (every slot taken, or the caller interrupted),
     * so it says nothing about the URL and a caller should not hold it against the URL.
     */
    public static final class Busy extends Refused {
        public Busy(String reason) {
            super(reason);
        }
    }

    /** Opens a connection to an address already checked, speaking for the host the URL names. */
    @FunctionalInterface
    interface Transport {
        Socket open(InetSocketAddress address, String host, Duration connectTimeout) throws IOException;
    }

    @FunctionalInterface
    interface Resolver {
        InetAddress[] resolve(String host) throws UnknownHostException;
    }

    /**
     * What to say and read once connected to {@code host}. {@code deadline} ({@link System#nanoTime}
     * scale) is when the caller stops waiting, for a conversation that has something to return early.
     */
    @FunctionalInterface
    interface Conversation<T> {
        T over(Socket socket, String host, long deadline) throws Refused, IOException;
    }

    /** A status line and its headers, names lower-cased. */
    record Head(int status, Map<String, String> headers) {}

    private static final int HTTPS_PORT = 443;
    static final int MAX_HEADER_BYTES = 16 * 1024;
    /** Headers that decide where the body ends, which a second, different value makes ambiguous. */
    private static final Set<String> FRAMING_HEADERS = Set.of("content-length", "transfer-encoding");

    private static final Pattern STATUS_LINE = Pattern.compile("HTTP/1\\.[01] (\\d{3})(?: .*)?");
    private static final Pattern CHUNK_SIZE = Pattern.compile("([0-9a-fA-F]{1,7})(?:;.*)?");

    private final Duration connectTimeout;
    private final Duration totalTimeout;
    private final Resolver resolver;
    private final Predicate<InetAddress> allowed;
    private final Transport transport;
    /** Any port, and an address as the host; otherwise a host name on 443 only. */
    private final boolean anyPortOrAddress;
    /**
     * Exchanges not yet finished, including ones the caller has stopped waiting for. A DNS lookup
     * cannot be interrupted and can outlive the total by the resolver's own timeout, so without this
     * a caller naming fresh hosts on a nameserver that never answers could hold threads without end.
     */
    private final Semaphore inFlight;

    GuardedHttps(
            Duration connectTimeout,
            Duration totalTimeout,
            int maxInFlight,
            boolean anyPortOrAddress,
            Resolver resolver,
            Predicate<InetAddress> allowed,
            Transport transport) {
        this.anyPortOrAddress = anyPortOrAddress;
        this.connectTimeout = connectTimeout;
        this.totalTimeout = totalTimeout;
        this.inFlight = new Semaphore(maxInFlight);
        this.resolver = resolver;
        this.allowed = allowed;
        this.transport = transport;
    }

    static Resolver systemResolver() {
        return InetAddress::getAllByName;
    }

    static Transport tlsTransport() {
        return (address, host, timeout) ->
                tls((SSLSocketFactory) SSLSocketFactory.getDefault(), address, host, timeout);
    }

    /**
     * Checks the URL's shape, resolves its host, checks every address, connects to a checked one and
     * holds the conversation there, all within the total. Port 443 only, unless this guard was made
     * for any port.
     */
    <T> T exchange(URI uri, Conversation<T> conversation) throws Refused {
        String host = requireHttpsHost(uri);
        int port = uri.getPort() == -1 ? HTTPS_PORT : uri.getPort();
        // Taken before the caller starts its own wait below, so it never falls after the caller's.
        long deadline = System.nanoTime() + totalTimeout.toNanos();
        if (!inFlight.tryAcquire()) {
            throw new Busy("too many requests in progress");
        }
        AtomicReference<Socket> open = new AtomicReference<>();
        CompletableFuture<T> result = new CompletableFuture<>();
        // A thread of its own rather than an executor's task: a started thread always runs its
        // finally, so the permit is returned even when the caller gives up first. Returned before the
        // result is, so a caller that got its answer never finds its own slot still taken.
        Thread worker;
        try {
            worker = Thread.ofVirtual().start(() -> {
                T value = null;
                Throwable failure = null;
                try {
                    value = connectAndConverse(host, port, deadline, conversation, open);
                } catch (Throwable e) {
                    failure = e;
                } finally {
                    inFlight.release();
                }
                if (failure == null) {
                    result.complete(value);
                } else {
                    result.completeExceptionally(failure);
                }
            });
        } catch (RuntimeException | Error e) {
            inFlight.release();
            throw e;
        }
        try {
            return result.get(totalTimeout.toMillis(), TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            throw noAnswer();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new Busy("interrupted");
        } catch (ExecutionException e) {
            if (e.getCause() instanceof Refused refused) {
                throw refused;
            }
            // The socket's own read timeout is the total too, and can fire first.
            if (e.getCause() instanceof SocketTimeoutException) {
                throw noAnswer();
            }
            throw new Refused("request failed: " + e.getCause().getClass().getSimpleName(), e.getCause());
        } finally {
            worker.interrupt();
            closeQuietly(open.get());
        }
    }

    private Refused noAnswer() {
        return new Refused("no answer within " + totalTimeout.toMillis() + " ms");
    }

    private <T> T connectAndConverse(
            String host, int port, long deadline, Conversation<T> conversation, AtomicReference<Socket> open)
            throws Refused, IOException {
        InetAddress[] addresses;
        try {
            addresses = resolver.resolve(host);
        } catch (UnknownHostException e) {
            throw new Refused("host does not resolve");
        }
        if (addresses.length == 0) {
            throw new Refused("host does not resolve");
        }
        // Every one, not only the one connected to: a host that also answers inward is refused,
        // whichever address a retry or another client would pick.
        for (InetAddress address : addresses) {
            if (!allowed.test(address)) {
                throw new Refused("host resolves to a non-public address");
            }
        }
        IOException lastFailure = null;
        for (InetAddress address : addresses) {
            Socket socket;
            try {
                socket = transport.open(new InetSocketAddress(address, port), host, connectTimeout);
            } catch (IOException e) {
                lastFailure = e;
                continue;
            }
            open.set(socket);
            try (socket) {
                socket.setSoTimeout((int) totalTimeout.toMillis());
                return conversation.over(socket, host, deadline);
            }
        }
        throw new Refused("could not connect", lastFailure);
    }

    /** Scheme, user info, port and shape, before anything is resolved. Returns the host. */
    private String requireHttpsHost(URI uri) throws Refused {
        // Case-insensitive, as RFC 3986 has it and as WebhookTargetPolicy saves it.
        if (!"https".equalsIgnoreCase(uri.getScheme())) {
            throw new Refused("not https");
        }
        if (uri.getRawUserInfo() != null) {
            throw new Refused("carries user info");
        }
        if (!anyPortOrAddress && uri.getPort() != -1 && uri.getPort() != HTTPS_PORT) {
            throw new Refused("not port 443");
        }
        String host = uri.getHost();
        if (host == null || host.isEmpty()) {
            throw new Refused("no host");
        }
        // An address is resolved to itself and checked like any other. Refusing one is not a safety
        // check but the GET's rule: its URLs name hosts. A certificate can still name an address.
        if (isAddress(host)) {
            if (!anyPortOrAddress) {
                throw new Refused("an address, not a host name");
            }
            return host.startsWith("[") ? host.substring(1, host.length() - 1) : host;
        }
        // The same host as without its root dot, which SNI cannot carry.
        return host.endsWith(".") ? host.substring(0, host.length() - 1) : host;
    }

    /** An IPv4 literal, or an IPv6 one with or without its brackets. */
    static boolean isAddress(String host) {
        return host.startsWith("[")
                || host.indexOf(':') >= 0
                || host.chars().allMatch(c -> Character.isDigit(c) || c == '.');
    }

    /** The request target: the raw path, {@code /} when there is none, and the raw query. */
    static String requestTarget(URI uri) {
        // URI keeps non-ASCII characters unescaped in its raw parts; the request line is ASCII.
        URI ascii = URI.create(uri.toASCIIString());
        String target = ascii.getRawPath() == null || ascii.getRawPath().isEmpty() ? "/" : ascii.getRawPath();
        return ascii.getRawQuery() == null ? target : target + "?" + ascii.getRawQuery();
    }

    /** The final status line and its headers, after any interim ones, charged against {@code headerBudget}. */
    static Head readHead(InputStream in, int[] headerBudget) throws Refused, IOException {
        while (true) {
            Head head = readOneHead(in, headerBudget);
            // An interim answer (100 Continue, 103 Early Hints) precedes the real one. 101 is final,
            // and nothing here asks for it.
            if (head.status() < 100 || head.status() >= 200 || head.status() == 101) {
                return head;
            }
        }
    }

    private static Head readOneHead(InputStream in, int[] headerBudget) throws Refused, IOException {
        var status = STATUS_LINE.matcher(readLine(in, headerBudget));
        if (!status.matches()) {
            throw new Refused("not an HTTP/1.1 answer");
        }
        Map<String, String> headers = new HashMap<>();
        for (String line = readLine(in, headerBudget); !line.isEmpty(); line = readLine(in, headerBudget)) {
            int colon = line.indexOf(':');
            if (colon <= 0) {
                throw new Refused("malformed header");
            }
            String name = line.substring(0, colon).strip().toLowerCase(Locale.ROOT);
            String value = line.substring(colon + 1).strip();
            String earlier = headers.put(name, value);
            if (earlier != null && !earlier.equals(value) && FRAMING_HEADERS.contains(name)) {
                throw new Refused("conflicting " + name);
            }
        }
        return new Head(Integer.parseInt(status.group(1)), headers);
    }

    /**
     * A chunked body into {@code sink}, at most {@code cap} bytes of it. True when the last chunk was
     * reached, false when the cap was and more remained. Chunk lines are charged against
     * {@code headerBudget}; trailers are not read, since the socket closes after the body.
     */
    static boolean readChunked(InputStream in, int[] headerBudget, int cap, ByteArrayOutputStream sink)
            throws Refused, IOException {
        while (true) {
            var size = CHUNK_SIZE.matcher(readLine(in, headerBudget));
            if (!size.matches()) {
                throw new Refused("malformed chunk");
            }
            int chunk = Integer.parseInt(size.group(1), 16);
            if (chunk == 0) {
                return true;
            }
            int room = cap - sink.size();
            byte[] data = in.readNBytes(Math.min(chunk, room));
            sink.write(data);
            if (chunk > room) {
                return false;
            }
            if (data.length != chunk) {
                throw new Refused("answer cut short");
            }
            if (!readLine(in, headerBudget).isEmpty()) {
                throw new Refused("malformed chunk");
            }
        }
    }

    /**
     * One line, without its CRLF, charged against a budget shared by every line of the answer
     * outside the body, so a server that never ends a line, or sends endless headers, is refused.
     */
    static String readLine(InputStream in, int[] budget) throws Refused, IOException {
        ByteArrayOutputStream line = new ByteArrayOutputStream();
        while (true) {
            int b = in.read();
            if (b == -1) {
                throw new Refused("answer cut short");
            }
            if (--budget[0] < 0) {
                throw new Refused("headers too large");
            }
            if (b == '\n') {
                byte[] bytes = line.toByteArray();
                int end = bytes.length > 0 && bytes[bytes.length - 1] == '\r' ? bytes.length - 1 : bytes.length;
                return new String(bytes, 0, end, StandardCharsets.ISO_8859_1);
            }
            line.write(b);
        }
    }

    /**
     * TLS to the checked address, verifying the certificate against the host name. Never through a
     * proxy: the address was checked as the one connected to, and a JVM-wide proxy setting would
     * move where the connection is made from.
     */
    static Socket tls(SSLSocketFactory factory, InetSocketAddress address, String host, Duration connectTimeout)
            throws IOException {
        // Security: plain TCP only as the carrier; TLS is layered on it below before any byte is sent.
        // nosemgrep: java.lang.security.audit.crypto.unencrypted-socket.unencrypted-socket
        Socket plain = new Socket(Proxy.NO_PROXY);
        try {
            plain.connect(address, (int) connectTimeout.toMillis());
            SSLSocket tls = (SSLSocket) factory.createSocket(plain, host, address.getPort(), true);
            tls.setSSLParameters(tlsParameters(tls.getSSLParameters(), host));
            tls.setSoTimeout((int) connectTimeout.toMillis());
            tls.startHandshake();
            return tls;
        } catch (IOException | RuntimeException e) {
            closeQuietly(plain);
            throw e;
        }
    }

    /**
     * Without endpoint identification an SSLSocket accepts any trusted certificate for any host, and
     * the address check would then be the only thing standing between this request and an impostor.
     * For an address, the certificate must name that address; SNI cannot carry one, so none is sent.
     */
    static SSLParameters tlsParameters(SSLParameters parameters, String host) {
        parameters.setEndpointIdentificationAlgorithm("HTTPS");
        parameters.setServerNames(isAddress(host) ? List.of() : List.of(new SNIHostName(host)));
        return parameters;
    }

    private static void closeQuietly(Socket socket) {
        if (socket == null) {
            return;
        }
        try {
            socket.close();
        } catch (IOException ignored) {
            // Nothing left to read from it either way.
        }
    }
}
