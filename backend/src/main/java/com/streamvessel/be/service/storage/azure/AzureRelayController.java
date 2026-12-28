package com.streamvessel.be.service.storage.azure;

import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.storage.StorageException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.time.Clock;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * Serves the links {@link AzureRelayLinks} makes: passes one blob's bytes through, adding the SAS
 * token on the way to Azure. The link is the authorization, so a request carries no user, and a refusal
 * is masked: whoever holds the link need not be the account's owner.
 */
@RestController
@RequiredArgsConstructor
public class AzureRelayController {

    static final List<String> PASSED_ON_READ = List.of(
            HttpHeaders.CONTENT_TYPE,
            HttpHeaders.CONTENT_ENCODING,
            HttpHeaders.CONTENT_LANGUAGE,
            HttpHeaders.CONTENT_DISPOSITION,
            HttpHeaders.CONTENT_RANGE,
            HttpHeaders.CONTENT_LENGTH,
            HttpHeaders.ACCEPT_RANGES,
            HttpHeaders.ETAG,
            HttpHeaders.LAST_MODIFIED);

    private static final Set<String> CONDITIONS_ON_READ =
            Set.of("if-match", "if-none-match", "if-modified-since", "if-unmodified-since");

    /** Azure's answers to a condition or a range, which a browser acts on by their status. */
    private static final Set<Integer> ANSWERED_BY_STATUS = Set.of(304, 412, 416);

    /** What an upload may set on its blob. Nothing else goes on, an access tier or a lease least of all. */
    private static final Set<String> BLOB_HEADERS_ON_WRITE = Set.copyOf(AzureStorageGateway.BLOB_HEADERS.values());

    private final AzureRelayLinks links;
    private final S3ConnectionRepository connections;
    private final S3ClientProvider clientProvider;
    private final Clock clock;

    private record Relay(AzureRelayTicket ticket, AzureBlobClient client) {}

    @GetMapping(AzureRelayLinks.PATH + "{token}")
    public void read(@PathVariable String token, HttpServletRequest request, HttpServletResponse response)
            throws IOException {
        Relay relay = open(token, AzureRelayTicket.Action.GET);
        if (!"GET".equals(request.getMethod())) {
            // Spring sends a HEAD here too, and answering it would read the whole blob.
            throw new ResponseStatusException(HttpStatus.METHOD_NOT_ALLOWED);
        }
        AzureRelayTicket ticket = relay.ticket();
        try (AzureResponse blob = StorageException.maskingOwnerAccount(() -> send(relay, request))) {
            response.setStatus(blob.status());
            PASSED_ON_READ.forEach(name -> set(response, name, blob.header(name)));
            set(response, HttpHeaders.CONTENT_TYPE, ticket.contentType());
            set(response, HttpHeaders.CONTENT_DISPOSITION, ticket.contentDisposition());
            keepFromActingAsTheApp(response);
            // Nginx would otherwise take the file to its own disk as fast as Azure sends it.
            response.setHeader("X-Accel-Buffering", "no");
            try {
                blob.body().transferTo(response.getOutputStream());
            } catch (IOException e) {
                // Aborted, not closed: closing would first read the rest of a file nobody is taking.
                blob.body().abort();
                throw e;
            }
        } catch (StorageException e) {
            if (!ANSWERED_BY_STATUS.contains(e.getStatusCode())) {
                throw e;
            }
            response.setStatus(e.getStatusCode());
        }
    }

    /**
     * Azure does not know {@code If-Range}, with which a browser resumes a download, and would answer it
     * with part of a file that has changed since. So the range is asked for on condition, and the whole
     * file when that fails.
     */
    private static AzureResponse send(Relay relay, HttpServletRequest request) {
        String range = request.getHeader(HttpHeaders.RANGE);
        String unchangedSince = request.getHeader(HttpHeaders.IF_RANGE);
        if (range == null || unchangedSince == null) {
            return relay.client().send(read(relay.ticket(), request).header("x-ms-range", range));
        }
        if (unchangedSince.startsWith("W/")) {
            return relay.client().send(read(relay.ticket(), request)); // a weak ETag never proves it the same
        }
        // An ETag stands in quotes; anything else is a date.
        String condition = unchangedSince.endsWith("\"") ? "if-match" : "if-unmodified-since";
        try {
            return relay.client()
                    .send(read(relay.ticket(), request)
                            .header("x-ms-range", range)
                            .header(condition, unchangedSince));
        } catch (StorageException e) {
            if (e.getStatusCode() != 412) {
                throw e;
            }
            return relay.client().send(read(relay.ticket(), request));
        }
    }

    private static AzureRequest read(AzureRelayTicket ticket, HttpServletRequest request) {
        AzureRequest read = AzureRequest.blob("GET", ticket.container(), ticket.blob());
        CONDITIONS_ON_READ.forEach(name -> read.header(name, request.getHeader(name)));
        return read.unbounded();
    }

    /**
     * Served from the app's own origin, where a page or an SVG would run as the signed-in user.
     * Browsers refuse to show a PDF under a sandbox, so a PDF goes without one.
     */
    private static void keepFromActingAsTheApp(HttpServletResponse response) {
        response.setHeader("X-Content-Type-Options", "nosniff");
        String type = String.valueOf(response.getContentType()).toLowerCase(Locale.ROOT);
        if (!type.split(";", 2)[0].strip().equals("application/pdf")) {
            response.setHeader("Content-Security-Policy", "sandbox");
        }
    }

    private static void set(HttpServletResponse response, String name, String value) {
        if (value != null) {
            response.setHeader(name, value);
        }
    }

    @PutMapping(AzureRelayLinks.PATH + "{token}")
    public void write(@PathVariable String token, HttpServletRequest request, HttpServletResponse response)
            throws IOException {
        Relay relay = open(
                token, AzureRelayTicket.Action.PUT, AzureRelayTicket.Action.CREATE, AzureRelayTicket.Action.PUT_BLOCK);
        long length = request.getContentLengthLong();
        if (length < 0) {
            throw new ResponseStatusException(HttpStatus.LENGTH_REQUIRED);
        }
        AzureRelayTicket ticket = relay.ticket();
        boolean block = ticket.action() == AzureRelayTicket.Action.PUT_BLOCK;
        AzureRequest write = block
                ? AzureStorageGateway.putBlock(ticket.container(), ticket.blob(), ticket.blockId())
                : putBlob(ticket, request);
        write.body(request.getInputStream(), length).unbounded();
        AzureResponse written =
                StorageException.maskingOwnerAccount(() -> relay.client().run(write));
        // Azure gives a block no ETag; its id stands in for one, as in AzureStorageGateway.
        set(response, HttpHeaders.ETAG, block ? "\"" + ticket.blockId() + "\"" : written.header("ETag"));
        response.setStatus(HttpStatus.CREATED.value());
    }

    private static AzureRequest putBlob(AzureRelayTicket ticket, HttpServletRequest request) {
        AzureRequest put = AzureRequest.blob("PUT", ticket.container(), ticket.blob())
                .header("x-ms-blob-type", "BlockBlob")
                // The header: MultipartBodyFilter hides a multipart type from getContentType().
                .header("x-ms-blob-content-type", request.getHeader(HttpHeaders.CONTENT_TYPE));
        for (String name : Collections.list(request.getHeaderNames())) {
            String lower = name.toLowerCase(Locale.ROOT);
            if (BLOB_HEADERS_ON_WRITE.contains(lower) || lower.startsWith(AzureStorageGateway.META)) {
                put.header(lower, request.getHeader(name));
            }
        }
        if (ticket.action() == AzureRelayTicket.Action.CREATE) {
            put.header("if-none-match", "*");
        }
        return put;
    }

    /** Never a 401, which the web app reads as its own session having ended. */
    private Relay open(String token, AzureRelayTicket.Action... allowed) {
        AzureRelayLinks.Opened opened =
                links.open(token).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        AzureRelayTicket ticket = opened.ticket();
        if (!List.of(allowed).contains(ticket.action())) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "This link is for something else");
        }
        if (!clock.instant().isBefore(ticket.expiresAt())) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "This link has expired");
        }
        return connections
                .findById(opened.connectionId())
                .filter(connection -> connection.getConnector() == Connector.AZURE)
                .map(connection -> new Relay(ticket, clientProvider.azureRelayClient(connection)))
                .filter(relay ->
                        AzureRelayLinks.storageOf(relay.client().account()).equals(opened.storage()))
                .orElseThrow(() -> new ResponseStatusException(
                        HttpStatus.GONE, "The connection was removed or leads to another account now"));
    }
}
