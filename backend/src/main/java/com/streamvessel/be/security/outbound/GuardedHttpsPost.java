package com.streamvessel.be.security.outbound;

import com.streamvessel.be.security.outbound.GuardedHttps.Refused;
import java.io.ByteArrayOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;
import java.util.regex.Pattern;

/**
 * One HTTPS POST to a URL a user chose, such as an automation's target: resolution, the address
 * check, the pinned connection and TLS are {@link GuardedHttps}'s.
 *
 * Unlike {@link GuardedHttpsGet}, any status is an answer: the caller records it and decides what
 * it means. A redirect is an answer too and is never followed, since its target would escape every
 * check. Of the answer's body only the first few bytes are kept, for the delivery log; the rest is
 * never read. Headers that would steer the request itself (its host, its framing, the connection
 * or a proxy) are refused, and so is any name or value that could smuggle in a header of its own.
 */
public final class GuardedHttpsPost {

    /** The status, and at most the configured number of bytes of the body, decoded from any chunking. */
    public record Answer(int status, byte[] body) {}

    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(5);
    private static final int MAX_ANSWER_BYTES = 2 * 1024;
    /** How long the body may keep the delivery waiting once the status has arrived. */
    private static final Duration BODY_WAIT = Duration.ofSeconds(2);
    /** Time left, after the body is given up, to hand the status back before the total runs out. */
    private static final Duration ANSWER_MARGIN = Duration.ofMillis(250);

    private static final Set<String> STEERING_HEADERS = Set.of(
            "host",
            "content-length",
            "transfer-encoding",
            "connection",
            "keep-alive",
            "te",
            "trailer",
            "upgrade",
            "expect");
    /** RFC 9110 token characters, the only ones a header name may hold. */
    private static final Pattern HEADER_NAME = Pattern.compile("[!#$%&'*+\\-.^_`|~0-9A-Za-z]+");
    /** Visible ASCII, spaces and tabs: a CR, LF or NUL would end the header and start another. */
    private static final Pattern HEADER_VALUE = Pattern.compile("[\\x20-\\x7e\\t]*");

    private final int maxAnswerBytes;
    private final GuardedHttps guarded;

    /**
     * Accepts what {@code WebhookTargetPolicy} accepts: any port, and an address as the host, as long
     * as every address is public. {@code totalTimeout} bounds one attempt (15 s for a delivery, 10 s
     * for a test the user waits on). {@code allowPrivate} lifts the public-address check, for a
     * self-hosted deployment whose targets live on its own network
     * ({@code app.webhooks.allow-private-targets}).
     */
    public GuardedHttpsPost(Duration totalTimeout, int maxInFlight, boolean allowPrivate) {
        this(
                CONNECT_TIMEOUT,
                totalTimeout,
                MAX_ANSWER_BYTES,
                maxInFlight,
                true,
                GuardedHttps.systemResolver(),
                allowPrivate ? address -> true : PublicAddresses::isPublic,
                GuardedHttps.tlsTransport());
    }

    GuardedHttpsPost(
            Duration connectTimeout,
            Duration totalTimeout,
            int maxAnswerBytes,
            int maxInFlight,
            boolean anyPortOrAddress,
            GuardedHttps.Resolver resolver,
            Predicate<InetAddress> allowed,
            GuardedHttps.Transport transport) {
        this.maxAnswerBytes = maxAnswerBytes;
        this.guarded = new GuardedHttps(
                connectTimeout, totalTimeout, maxInFlight, anyPortOrAddress, resolver, allowed, transport);
    }

    /**
     * Posts {@code body} with {@code headers} (Content-Type among them, if the target needs one) and
     * returns whatever status came back.
     *
     * @throws Refused when the request was not made or no answer came: the URL or a header is not
     *     acceptable, the host resolves somewhere not allowed, nothing could be connected to, or the
     *     target did not answer in time or not in HTTP.
     */
    public Answer post(URI uri, Map<String, String> headers, byte[] body) throws Refused {
        String callerHeaders = headerLines(headers);
        return guarded.exchange(uri, (socket, host, deadline) -> {
            OutputStream out = socket.getOutputStream();
            try {
                // One write, so head and body leave in one TLS record and Nagle never holds the body back.
                out.write(request(uri, host, callerHeaders, body));
                out.flush();
            } catch (IOException writeFailed) {
                // A target may answer and close before taking the whole body (an early 401 or 413):
                // that answer is the one to record, if it can still be read.
                try {
                    return read(socket, deadline);
                } catch (IOException | Refused unread) {
                    writeFailed.addSuppressed(unread);
                    throw writeFailed;
                }
            }
            return read(socket, deadline);
        });
    }

    /** The caller's headers as request lines, refused before anything is resolved if any would steer or smuggle. */
    private static String headerLines(Map<String, String> headers) throws Refused {
        StringBuilder lines = new StringBuilder();
        Set<String> seen = new HashSet<>();
        for (Map.Entry<String, String> header : headers.entrySet()) {
            String name = header.getKey();
            String value = header.getValue();
            if (name == null || !HEADER_NAME.matcher(name).matches()) {
                throw new Refused("malformed header name");
            }
            String lower = name.toLowerCase(Locale.ROOT);
            if (STEERING_HEADERS.contains(lower) || lower.startsWith("proxy-")) {
                throw new Refused("header " + lower + " is the guard's to set");
            }
            if (!seen.add(lower)) {
                throw new Refused("header " + lower + " given twice");
            }
            if (value == null || !HEADER_VALUE.matcher(value).matches()) {
                throw new Refused("malformed value for header " + lower);
            }
            lines.append(name).append(": ").append(value).append("\r\n");
        }
        if (!seen.contains("user-agent")) {
            lines.append("User-Agent: StreamVessel\r\n");
        }
        if (!seen.contains("accept-encoding")) {
            lines.append("Accept-Encoding: identity\r\n");
        }
        return lines.toString();
    }

    private static byte[] request(URI uri, String host, String callerHeaders, byte[] body) {
        String name = host.indexOf(':') >= 0 ? "[" + host + "]" : host; // an IPv6 address keeps its brackets
        String head = "POST " + GuardedHttps.requestTarget(uri) + " HTTP/1.1\r\n"
                + "Host: " + (uri.getPort() == -1 ? name : name + ":" + uri.getPort()) + "\r\n"
                + callerHeaders
                + "Content-Length: " + body.length + "\r\n"
                + "Connection: close\r\n\r\n";
        byte[] headBytes = head.getBytes(StandardCharsets.US_ASCII);
        byte[] request = Arrays.copyOf(headBytes, headBytes.length + body.length);
        System.arraycopy(body, 0, request, headBytes.length, body.length);
        return request;
    }

    private Answer read(Socket socket, long deadline) throws Refused, IOException {
        InputStream in = socket.getInputStream();
        int[] headerBudget = {GuardedHttps.MAX_HEADER_BYTES};
        GuardedHttps.Head head = GuardedHttps.readHead(in, headerBudget);
        // The status is the answer. The body is only for the log, so it gets a short wait of its own,
        // over all of it and ending before the caller stops waiting, and gives up what it has rather
        // than failing a delivery the target already accepted.
        long bodyDeadline = Math.min(System.nanoTime() + BODY_WAIT.toNanos(), deadline - ANSWER_MARGIN.toNanos());
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        try {
            excerpt(new Until(in, socket, bodyDeadline), head, headerBudget, body);
        } catch (IOException | Refused e) {
            // Slow, reset, cut short or framed badly: keep what came.
        }
        return new Answer(head.status(), body.toByteArray());
    }

    /** At most the cap of the body into {@code sink}; nothing when it is compressed or framed unknowably. */
    private void excerpt(InputStream in, GuardedHttps.Head head, int[] headerBudget, ByteArrayOutputStream sink)
            throws Refused, IOException {
        String encoding = head.headers().get("content-encoding");
        if (encoding != null && !encoding.equalsIgnoreCase("identity")) {
            return;
        }
        String transferEncoding = head.headers().get("transfer-encoding");
        if (transferEncoding != null) {
            if (transferEncoding.equalsIgnoreCase("chunked")) {
                GuardedHttps.readChunked(in, headerBudget, maxAnswerBytes, sink);
            }
            return;
        }
        long limit = maxAnswerBytes;
        String length = head.headers().get("content-length");
        if (length != null) {
            try {
                limit = Math.min(limit, Long.parseLong(length));
            } catch (NumberFormatException e) {
                return;
            }
        }
        // Without a length the body runs until the server closes, which Connection: close asked for.
        // Read in pieces, so a failure part-way keeps the pieces already read.
        byte[] buffer = new byte[512];
        while (sink.size() < limit) {
            int read = in.read(buffer, 0, (int) Math.min(buffer.length, limit - sink.size()));
            if (read == -1) {
                return;
            }
            sink.write(buffer, 0, read);
        }
    }

    /** Reads that end, as at the end of the stream, once a deadline has passed, however the bytes trickle. */
    private static final class Until extends FilterInputStream {
        private final Socket socket;
        private final long deadline;

        Until(InputStream in, Socket socket, long deadline) {
            super(in);
            this.socket = socket;
            this.deadline = deadline;
        }

        @Override
        public int read() throws IOException {
            return waitLeft() ? super.read() : -1;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            return waitLeft() ? super.read(b, off, len) : -1;
        }

        /** Sets the socket to wait at most until the deadline; false once it has passed. */
        private boolean waitLeft() throws IOException {
            long millis = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime());
            if (millis < 1) {
                return false;
            }
            socket.setSoTimeout((int) millis);
            return true;
        }
    }
}
