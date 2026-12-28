package com.streamvessel.be.webhook;

import com.streamvessel.be.security.outbound.PublicAddresses;
import com.streamvessel.be.webhook.dto.WebhookErrorCode;
import java.net.InetAddress;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.UnknownHostException;
import java.util.Locale;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Where an automation may send: an absolute https URL with no credentials or fragment, whose host
 * resolves only to public addresses. Checked here on create and edit; the delivery worker checks
 * the address again on every send, since DNS can change. {@code app.storage.allow-private-endpoints}
 * does not lift this; {@code app.webhooks.allow-private-targets} (off by default) does, for a
 * self-hosted deployment.
 */
@Component
public class WebhookTargetPolicy {

    private static final int HTTPS_PORT = 443;

    /** A seam so tests can resolve names without DNS. */
    @FunctionalInterface
    public interface Resolver {
        InetAddress[] resolve(String host) throws UnknownHostException;
    }

    private final Resolver resolver;
    private final boolean allowPrivateTargets;

    @Autowired
    public WebhookTargetPolicy(@Value("${app.webhooks.allow-private-targets:false}") boolean allowPrivateTargets) {
        this(InetAddress::getAllByName, allowPrivateTargets);
    }

    public WebhookTargetPolicy(Resolver resolver, boolean allowPrivateTargets) {
        this.resolver = resolver;
        this.allowPrivateTargets = allowPrivateTargets;
    }

    public WebhookTarget check(String url) {
        String trimmed = url.trim();
        URI uri;
        try {
            uri = new URI(trimmed);
        } catch (URISyntaxException e) {
            throw invalid("This isn't a valid address.");
        }
        if (!"https".equalsIgnoreCase(uri.getScheme())) {
            throw invalid("The address must start with https://.");
        }
        if (uri.getHost() == null) {
            throw invalid("The address has no host.");
        }
        if (uri.getRawUserInfo() != null) {
            throw invalid("Put credentials in a header, not in the address.");
        }
        if (uri.getRawFragment() != null) {
            throw invalid("The address can't have a # fragment.");
        }
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        if (!allowPrivateTargets) {
            requirePublic(host);
        }
        int port = uri.getPort();
        return new WebhookTarget(trimmed, port == -1 || port == HTTPS_PORT ? host : host + ":" + port);
    }

    /** A typed host keyed as {@link #check} keys a URL's: lowercased, port kept only when not 443. */
    public static String normalizeHost(String host) {
        String lower = host.trim().toLowerCase(Locale.ROOT);
        return lower.endsWith(":" + HTTPS_PORT) ? lower.substring(0, lower.length() - 4) : lower;
    }

    private void requirePublic(String host) {
        // URI keeps an IPv6 literal's brackets; the resolver wants the address alone.
        String bare = host.startsWith("[") && host.endsWith("]") ? host.substring(1, host.length() - 1) : host;
        InetAddress[] addresses;
        try {
            addresses = resolver.resolve(bare);
        } catch (UnknownHostException e) {
            throw invalid("The address's host doesn't resolve.");
        }
        if (!PublicAddresses.allPublic(addresses)) {
            throw new WebhookException(
                    WebhookErrorCode.PrivateAddress, "The address must be reachable on the public internet.");
        }
    }

    private static WebhookException invalid(String message) {
        return new WebhookException(WebhookErrorCode.TargetUrlInvalid, message);
    }
}
