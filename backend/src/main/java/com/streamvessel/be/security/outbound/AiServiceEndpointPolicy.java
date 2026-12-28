package com.streamvessel.be.security.outbound;

import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.util.Collection;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import org.apache.http.conn.DnsResolver;
import org.apache.http.impl.conn.SystemDefaultDnsResolver;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.context.properties.bind.Bindable;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

/**
 * Which AI service URLs the assistant will call: https, at a host whose every address is public
 * ({@link PublicAddresses}, the check storage endpoints get). A dedicated install may name private
 * hosts in {@code app.assistant.private-hosts}; those may use any address and plain http. Nothing
 * else widens it. See {@code docs/design-notes/assistant.md}.
 */
@Component
public class AiServiceEndpointPolicy {

    /** A host this policy refused. An {@link UnknownHostException}, so a connect fails before it starts. */
    public static final class RefusedHost extends UnknownHostException {
        RefusedHost(String host) {
            super("Refusing to connect to " + host + ": it resolves to an address that is not on the public internet");
        }
    }

    private final Set<String> privateHosts;
    private final DnsResolver resolver;

    @Autowired
    public AiServiceEndpointPolicy(Environment environment) {
        this(
                Binder.get(environment)
                        .bind("app.assistant.private-hosts", Bindable.listOf(String.class))
                        .orElse(List.of()),
                SystemDefaultDnsResolver.INSTANCE);
    }

    public AiServiceEndpointPolicy(Collection<String> privateHosts) {
        this(privateHosts, SystemDefaultDnsResolver.INSTANCE);
    }

    AiServiceEndpointPolicy(Collection<String> privateHosts, DnsResolver system) {
        this.privateHosts = privateHosts.stream()
                .map(AiServiceEndpointPolicy::comparableHost)
                .filter(host -> !host.isEmpty())
                .collect(Collectors.toUnmodifiableSet());
        this.resolver = host -> isPrivateHostAllowed(host) ? system.resolve(host) : publicAddressesOf(system, host);
    }

    private static String comparableHost(String host) {
        String trimmed = host.trim().toLowerCase(Locale.ROOT);
        return trimmed.endsWith(".") ? trimmed.substring(0, trimmed.length() - 1) : trimmed;
    }

    private boolean isPrivateHostAllowed(String host) {
        return host != null && privateHosts.contains(comparableHost(host));
    }

    private static InetAddress[] publicAddressesOf(DnsResolver system, String host) throws UnknownHostException {
        InetAddress[] addresses = system.resolve(host);
        if (addresses.length == 0) {
            throw new UnknownHostException(host);
        }
        for (InetAddress address : addresses) {
            if (!PublicAddresses.isPublic(address)) {
                throw new RefusedHost(host);
            }
        }
        return addresses;
    }

    /** Every AI service call resolves through this, on every connect. */
    public DnsResolver dnsResolver() {
        return resolver;
    }

    /**
     * Why this base URL will not be used, or empty when it may be. A host that does not resolve yet
     * is allowed here; {@link #dnsResolver()} judges it again on every connect.
     */
    public Optional<String> refusal(URI uri) {
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        String host = uri.getHost();
        if (host == null || host.isBlank()) {
            return Optional.of("The AI service URL must name a host");
        }
        if (uri.getUserInfo() != null) {
            return Optional.of("The AI service URL must not carry a user name or password");
        }
        boolean privateHost = isPrivateHostAllowed(host);
        if (!scheme.equals("https") && !(privateHost && scheme.equals("http"))) {
            return Optional.of("The AI service URL must start with https://");
        }
        if (privateHost) {
            return Optional.empty();
        }
        try {
            resolver.resolve(host);
        } catch (RefusedHost refused) {
            return Optional.of("The AI service URL must be reachable on the public internet");
        } catch (UnknownHostException notYetResolvable) {
            // Allowed, as above.
        }
        return Optional.empty();
    }
}
