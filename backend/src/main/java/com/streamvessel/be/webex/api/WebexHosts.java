package com.streamvessel.be.webex.api;

import java.net.URI;
import java.util.Locale;

/**
 * Where a Webex token may be sent: over https to {@code webexapis.com} and nothing else, the next
 * page links of a listing included. A recording's temporary download link is signed by itself and
 * lives on another host; it never gets the token.
 */
public final class WebexHosts {

    public static final String API_HOST = "webexapis.com";

    private WebexHosts() {}

    public static boolean mayCarryToken(URI uri) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null) {
            return false;
        }
        if (uri.getUserInfo() != null || (uri.getPort() != -1 && uri.getPort() != 443)) {
            return false;
        }
        return API_HOST.equals(uri.getHost().toLowerCase(Locale.ROOT));
    }

    /**
     * A next-page link Webex sent: only followed with the token when it stays on the API host and on
     * the listing it continues ({@code /v1/recordings}, {@code /v1/people}, {@code /v1/webhooks}).
     */
    public static URI requireNextLink(String url, String listingPath) {
        URI uri = requireTokenHost(url);
        String path = uri.getPath();
        if (path == null || !(path.equals(listingPath) || path.startsWith(listingPath + "/"))) {
            throw new WebexApiException(502, null, "Webex sent a next link outside " + listingPath);
        }
        return uri;
    }

    public static URI requireTokenHost(String url) {
        URI uri;
        try {
            uri = URI.create(url);
        } catch (IllegalArgumentException e) {
            throw new WebexApiException(502, null, "Webex sent a link that is not a URL");
        }
        if (!mayCarryToken(uri)) {
            throw new WebexApiException(502, null, "Webex sent a link outside " + API_HOST);
        }
        return uri;
    }

    /** A temporary download link: https only, and never trusted with the token. */
    public static URI requireHttps(String url) {
        try {
            URI uri = URI.create(url);
            if ("https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null && uri.getUserInfo() == null) {
                return uri;
            }
        } catch (IllegalArgumentException e) {
            // fall through
        }
        throw new WebexApiException(502, null, "Webex sent a download link that is not https");
    }
}
