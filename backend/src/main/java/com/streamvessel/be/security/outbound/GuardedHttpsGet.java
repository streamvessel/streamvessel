package com.streamvessel.be.security.outbound;

import com.streamvessel.be.security.SafeRedirect;
import com.streamvessel.be.security.outbound.GuardedHttps.Refused;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.function.Predicate;

/**
 * One HTTPS GET to a URL someone outside this deployment chose, made so that it can reach only the
 * public internet: resolution, the address check, the pinned connection and TLS are {@link
 * GuardedHttps}'s.
 *
 * Only 200 is an answer. A redirect is never followed, since its target would escape every check.
 * The response is capped in size, and the whole exchange, resolution included, in time. HTTP/1.1
 * with Connection: close, identity encoding only; that is all a small JSON document needs.
 */
public final class GuardedHttpsGet {

    private final int maxBodyBytes;
    private final GuardedHttps guarded;

    public GuardedHttpsGet(Duration connectTimeout, Duration totalTimeout, int maxBodyBytes, int maxInFlight) {
        this(
                connectTimeout,
                totalTimeout,
                maxBodyBytes,
                maxInFlight,
                GuardedHttps.systemResolver(),
                PublicAddresses::isPublic,
                GuardedHttps.tlsTransport());
    }

    GuardedHttpsGet(
            Duration connectTimeout,
            Duration totalTimeout,
            int maxBodyBytes,
            int maxInFlight,
            GuardedHttps.Resolver resolver,
            Predicate<InetAddress> allowed,
            GuardedHttps.Transport transport) {
        this.maxBodyBytes = maxBodyBytes;
        this.guarded = new GuardedHttps(connectTimeout, totalTimeout, maxInFlight, false, resolver, allowed, transport);
    }

    /** The body of a 200 answer, at most the configured size. */
    public byte[] get(URI uri) throws Refused {
        return guarded.exchange(uri, (socket, host, deadline) -> {
            send(socket.getOutputStream(), uri, host);
            return read(socket.getInputStream());
        });
    }

    private static void send(OutputStream out, URI uri, String host) throws IOException {
        String request = "GET " + GuardedHttps.requestTarget(uri) + " HTTP/1.1\r\n"
                + "Host: " + host + "\r\n"
                + "Accept: application/json\r\n"
                + "Accept-Encoding: identity\r\n"
                + "User-Agent: StreamVessel\r\n"
                + "Connection: close\r\n\r\n";
        out.write(request.getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }

    private byte[] read(InputStream in) throws Refused, IOException {
        int[] headerBudget = {GuardedHttps.MAX_HEADER_BYTES};
        GuardedHttps.Head head = GuardedHttps.readHead(in, headerBudget);
        int code = head.status();
        if (code >= 300 && code < 400) {
            throw new Refused("answered with a redirect (" + code + "), which is never followed");
        }
        if (code != 200) {
            throw new Refused("answered " + code);
        }
        String encoding = head.headers().get("content-encoding");
        if (encoding != null && !encoding.equalsIgnoreCase("identity")) {
            throw new Refused("content encoding " + SafeRedirect.forLog(encoding));
        }
        String transferEncoding = head.headers().get("transfer-encoding");
        if (transferEncoding != null) {
            if (!transferEncoding.equalsIgnoreCase("chunked")) {
                throw new Refused("transfer encoding " + SafeRedirect.forLog(transferEncoding));
            }
            ByteArrayOutputStream body = new ByteArrayOutputStream();
            if (!GuardedHttps.readChunked(in, headerBudget, maxBodyBytes, body)) {
                throw new Refused("larger than " + maxBodyBytes + " bytes");
            }
            return body.toByteArray();
        }
        String length = head.headers().get("content-length");
        if (length != null) {
            long declared;
            try {
                declared = Long.parseLong(length);
            } catch (NumberFormatException e) {
                throw new Refused("malformed content length");
            }
            if (declared < 0 || declared > maxBodyBytes) {
                throw new Refused("larger than " + maxBodyBytes + " bytes");
            }
            byte[] body = in.readNBytes((int) declared);
            if (body.length != declared) {
                throw new Refused("answer cut short");
            }
            return body;
        }
        // Neither: the body runs until the server closes, which Connection: close asked for.
        byte[] body = in.readNBytes(maxBodyBytes + 1);
        if (body.length > maxBodyBytes) {
            throw new Refused("larger than " + maxBodyBytes + " bytes");
        }
        return body;
    }
}
