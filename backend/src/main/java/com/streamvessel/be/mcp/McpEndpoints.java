package com.streamvessel.be.mcp;

import jakarta.servlet.http.HttpServletRequest;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;
import org.springframework.web.servlet.support.ServletUriComponentsBuilder;
import org.springframework.web.util.UriComponentsBuilder;

/**
 * Where the MCP endpoint and its OAuth discovery live. One definition, because the 401 challenge, the
 * metadata document and the authorization server's resource check must all name the same URL, and
 * Claude requires it to equal the one the user typed. Built from the request (docs/configuration.md,
 * Domains), except on the dedicated MCP host: see docs/design-notes/mcp-oauth.md, The dedicated MCP
 * host.
 */
@Component
public class McpEndpoints {

    /** The MCP endpoint, as pinned by spring.ai.mcp.server.streamable-http.mcp-endpoint. */
    public static final String MCP_PATH = "/mcp";

    /** RFC 9728's well-known prefix; the document for /mcp is this plus {@link #MCP_PATH}. */
    public static final String PROTECTED_RESOURCE_METADATA_PREFIX = "/.well-known/oauth-protected-resource";

    private static final String PROTECTED_RESOURCE_METADATA = PROTECTED_RESOURCE_METADATA_PREFIX + MCP_PATH;

    /** The dedicated host's origin, which is also its resource, or null when there is none. */
    private final String publicOrigin;

    /** The web app's authorization server, which the dedicated host names. */
    private final String authorizationServer;

    public McpEndpoints(
            McpProperties properties,
            @Value("${app.front-end.base-url}") String frontEndBaseUrl,
            @Value("${server.servlet.context-path:}") String contextPath) {
        String publicUrl = properties.publicUrl();
        if (publicUrl == null || publicUrl.isBlank()) {
            this.publicOrigin = null;
            this.authorizationServer = null;
            return;
        }
        URI parsed;
        try {
            parsed = new URI(publicUrl.strip());
        } catch (URISyntaxException e) {
            parsed = null;
        }
        if (parsed == null
                || !("https".equalsIgnoreCase(parsed.getScheme()) || "http".equalsIgnoreCase(parsed.getScheme()))
                || parsed.getHost() == null
                || !(parsed.getRawPath().isEmpty() || parsed.getRawPath().equals("/"))
                || parsed.getRawQuery() != null
                || parsed.getRawFragment() != null) {
            throw new IllegalStateException(
                    "app.mcp.public-url must be a bare origin such as https://mcp.example.com: " + publicUrl);
        }
        // Spelled as the request side is, with a default port left out, so the two compare.
        String scheme = parsed.getScheme().toLowerCase(Locale.ROOT);
        int port = parsed.getPort();
        boolean defaultPort = ("https".equals(scheme) && port == 443) || ("http".equals(scheme) && port == 80);
        this.publicOrigin = UriComponentsBuilder.newInstance()
                .scheme(scheme)
                .host(parsed.getHost().toLowerCase(Locale.ROOT))
                .port(defaultPort ? -1 : port)
                .toUriString();
        this.authorizationServer = withoutTrailingSlash(frontEndBaseUrl.strip()) + contextPath;
    }

    /** The protected resource for the current request's host. */
    public String resource() {
        return resource(currentRequest());
    }

    String resource(HttpServletRequest request) {
        return onPublicHost(request) ? publicOrigin : base(request) + MCP_PATH;
    }

    /** The authorization server the current request's host names. */
    public String authorizationServer() {
        HttpServletRequest request = currentRequest();
        return onPublicHost(request) ? authorizationServer : base(request);
    }

    /**
     * Where the protected resource metadata is served. RFC 9728 puts the well-known prefix between the
     * origin and the resource's path, which on the dedicated host is empty.
     */
    public String protectedResourceMetadata(HttpServletRequest request) {
        return onPublicHost(request)
                ? publicOrigin + PROTECTED_RESOURCE_METADATA_PREFIX
                : base(request) + PROTECTED_RESOURCE_METADATA;
    }

    /**
     * Whether an RFC 8707 {@code resource} names this deployment's MCP: the dedicated host, or the
     * current host's /mcp. A trailing slash is ignored, because a client that parses
     * {@code https://mcp.example.com} sends it back as {@code https://mcp.example.com/}.
     */
    public boolean isOwnResource(String resource) {
        String asked = withoutTrailingSlash(resource);
        return asked.equalsIgnoreCase(publicOrigin) || asked.equals(base(currentRequest()) + MCP_PATH);
    }

    /** Scheme, host and port; ServletUriComponentsBuilder leaves a default port out, as the constructor does. */
    private boolean onPublicHost(HttpServletRequest request) {
        return publicOrigin != null
                && publicOrigin.equalsIgnoreCase(ServletUriComponentsBuilder.fromContextPath(request)
                        .replacePath(null)
                        .build()
                        .toUriString());
    }

    /** This deployment's base URL for a request: scheme, host, port and context path. */
    private static String base(HttpServletRequest request) {
        return ServletUriComponentsBuilder.fromContextPath(request).build().toUriString();
    }

    private static HttpServletRequest currentRequest() {
        return ((ServletRequestAttributes) RequestContextHolder.currentRequestAttributes()).getRequest();
    }

    private static String withoutTrailingSlash(String url) {
        return url.endsWith("/") ? url.substring(0, url.length() - 1) : url;
    }
}
