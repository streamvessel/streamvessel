package com.streamvessel.be.mcp.oauth;

import com.streamvessel.be.security.SafeRedirect;
import com.streamvessel.be.security.outbound.GuardedHttps;
import com.streamvessel.be.util.JsonNodes;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.ArrayList;
import java.util.List;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document): a client whose
 * {@code client_id} is an HTTPS URL is described by the JSON document at that URL, so it never
 * registers. Claude uses one whenever the metadata advertises support, which ends the growth of the
 * client table that DCR's one registration per connection causes.
 *
 * The document is held to what a registration is held to, and a little more: its {@code client_id}
 * must equal the URL it was fetched from, so one site cannot describe a client another site names;
 * every redirect URI must pass {@link RedirectUriPolicy}, so a document can only send codes where a
 * DCR registration could; and it must describe a public client, the only kind served here.
 */
final class ClientMetadataDocuments {

    /** The column's width; a longer URL is not a client id this server can store. */
    static final int MAX_CLIENT_ID_LENGTH = 512;
    /** The draft's suggested cap. A real document is a few hundred bytes. */
    static final int MAX_DOCUMENT_BYTES = 5 * 1024;

    private static final JsonMapper JSON = JsonMapper.builder().build();

    /** Where a document comes from; the guarded fetch in production, a map in the flow test. */
    @FunctionalInterface
    interface Fetcher {
        byte[] fetch(URI uri) throws GuardedHttps.Refused;
    }

    /** A URL that is not a client id, or a document that does not describe a client of ours. */
    static final class Invalid extends Exception {
        Invalid(String reason) {
            super(reason);
        }
    }

    /** What a document says that is kept; everything else is applied by {@link McpOAuthClients#shape}. */
    record Document(String clientName, List<String> redirectUris) {}

    private final Fetcher fetcher;
    private final RedirectUriPolicy redirects;

    ClientMetadataDocuments(Fetcher fetcher, RedirectUriPolicy redirects) {
        this.fetcher = fetcher;
        this.redirects = redirects;
    }

    /**
     * Whether a client id names a document rather than a registration. DCR issues opaque ids, so
     * the two cannot collide.
     */
    static boolean isDocumentUrl(String clientId) {
        return clientId != null && clientId.startsWith("https://");
    }

    /**
     * The document at {@code clientId}, fetched and checked.
     *
     * @throws Invalid when the URL is not a valid client id or the document does not describe a
     *     client of ours
     * @throws GuardedHttps.Refused when no document could be fetched, which includes an answer
     *     that is not a JSON object with a {@code client_id}: a CDN or gateway error page served
     *     with 200 says nothing about what the publisher meant, so it must not count as a changed
     *     document
     */
    Document resolve(String clientId) throws Invalid, GuardedHttps.Refused {
        URI url = requireClientIdUrl(clientId);
        JsonNode document;
        try {
            document = JSON.readTree(fetcher.fetch(url));
        } catch (JacksonException e) {
            throw new GuardedHttps.Refused("answered with something other than JSON");
        }
        if (document == null || !document.isObject()) {
            throw new GuardedHttps.Refused("answered with something other than a JSON object");
        }
        if (!document.has("client_id")) {
            // A gateway's JSON error object, not a document that says something different.
            throw new GuardedHttps.Refused("answered with a JSON object that is no metadata document");
        }
        if (!clientId.equals(JsonNodes.text(document.get("client_id")))) {
            throw new Invalid("its client_id is not the URL it was fetched from");
        }
        // A secret in a document anyone can read is no secret, and the draft forbids it.
        if (document.has("client_secret") || document.has("client_secret_expires_at")) {
            throw new Invalid("it declares a client secret");
        }
        if (document.has("token_endpoint_auth_method")
                && !"none".equals(JsonNodes.text(document.get("token_endpoint_auth_method")))) {
            throw new Invalid("it is not a public client");
        }
        return new Document(
                McpOAuthClients.displayName(JsonNodes.text(document.get("client_name"))), redirectUrisOf(document));
    }

    /**
     * The draft's rules for the URL itself: https, a path, no fragment, user info or dot segments.
     * A query is refused too, which the draft only discourages, and the port must be 443, which is
     * where every client of ours publishes.
     */
    static URI requireClientIdUrl(String clientId) throws Invalid {
        if (clientId.length() > MAX_CLIENT_ID_LENGTH) {
            throw new Invalid("longer than " + MAX_CLIENT_ID_LENGTH + " characters");
        }
        URI url;
        try {
            url = new URI(clientId);
        } catch (URISyntaxException e) {
            throw new Invalid("not a URL");
        }
        if (!"https".equals(url.getScheme())
                || url.getHost() == null
                || url.getRawUserInfo() != null
                || url.getRawQuery() != null
                || url.getRawFragment() != null
                || (url.getPort() != -1 && url.getPort() != 443)) {
            throw new Invalid("not an https URL with only a host and a path");
        }
        String path = url.getPath();
        if (path == null || path.isEmpty() || path.equals("/")) {
            throw new Invalid("no path");
        }
        for (String segment : path.split("/", -1)) {
            if (segment.equals(".") || segment.equals("..")) {
                throw new Invalid("a dot segment in its path");
            }
        }
        return url;
    }

    private List<String> redirectUrisOf(JsonNode document) throws Invalid {
        JsonNode uris = document.get("redirect_uris");
        if (uris == null || !uris.isArray() || uris.isEmpty() || uris.size() > RedirectUriPolicy.MAX_REDIRECT_URIS) {
            throw new Invalid("redirect_uris is not a list of 1 to " + RedirectUriPolicy.MAX_REDIRECT_URIS + " URIs");
        }
        List<String> out = new ArrayList<>();
        for (JsonNode uri : uris) {
            String value = JsonNodes.text(uri);
            if (value == null || !redirects.registrable(value)) {
                throw new Invalid("a redirect URI is not allowed: "
                        + (value == null ? "not a string" : SafeRedirect.forLog(value)));
            }
            out.add(value);
        }
        return out;
    }
}
