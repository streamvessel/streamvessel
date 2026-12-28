package com.streamvessel.be.zoom.api;

import java.net.URI;
import java.util.Locale;

/**
 * Where a Zoom token may be sent: over https to {@code zoom.us} or a host under it
 * ({@code api.zoom.us}, and the {@code usNNweb.zoom.us} hosts recording download links name).
 * Anything else, including the CDN a download redirects to, gets no Authorization header.
 */
public final class ZoomHosts {

    private ZoomHosts() {}

    public static boolean mayCarryToken(URI uri) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null) {
            return false;
        }
        if (uri.getUserInfo() != null || (uri.getPort() != -1 && uri.getPort() != 443)) {
            return false;
        }
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        return host.equals("zoom.us") || host.endsWith(".zoom.us");
    }

    public static URI requireTokenHost(String url) {
        URI uri;
        try {
            uri = URI.create(url);
        } catch (IllegalArgumentException e) {
            throw new ZoomApiException(502, null, "Zoom sent a download link that is not a URL");
        }
        if (!mayCarryToken(uri)) {
            throw new ZoomApiException(502, null, "Zoom sent a download link outside zoom.us");
        }
        return uri;
    }

    /** A redirect target: https only, and never trusted with the token. */
    public static URI requireHttps(String location) {
        try {
            URI uri = URI.create(location);
            if ("https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null) {
                return uri;
            }
        } catch (IllegalArgumentException e) {
            // fall through
        }
        throw new ZoomApiException(502, null, "Zoom redirected the download somewhere that is not https");
    }
}
