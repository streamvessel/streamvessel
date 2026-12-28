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
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.properties.bind.Bindable;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

/**
 * Which storage endpoints the backend will talk to: http or https, at a host whose every address is
 * public ({@link PublicAddresses}), unless {@code app.storage.allow-private-endpoints} lifts the
 * address rule for every host. Every client for a user's endpoint resolves through
 * {@link #dnsResolver()}, by way of {@code GuardedHttp.clientBuilder}. A dedicated install's own
 * clients for the provider's S3 and STS hosts ({@code provider.storage-hosts}) resolve through
 * {@link #providerStorageDnsResolver()} instead, which allows exactly those hosts on any address;
 * see {@code docs/design-notes/secrets-and-storage.md} ("Storage endpoints").
 */
@Component
public class StorageEndpointPolicy {

    /** A host this policy refused. An {@link UnknownHostException} so every caller that already
     *  reads an unresolvable endpoint as a field error on {@code serviceEndpoint} reads this one so. */
    public static final class RefusedHost extends UnknownHostException {
        RefusedHost(String host) {
            super("Refusing to connect to " + host + ": it resolves to an address that is not on the public internet");
        }

        private RefusedHost(String host, String reason) {
            super("Refusing to connect to " + host + ": " + reason);
        }
    }

    private final boolean allowPrivateNetworks;
    private final Set<String> providerStorageHosts;
    private final DnsResolver resolver;
    private final DnsResolver providerStorageResolver;
    private final DnsResolver providerStorageOnlyResolver;

    @Autowired
    public StorageEndpointPolicy(
            @Value("${app.storage.allow-private-endpoints:false}") boolean allowPrivateNetworks,
            Environment environment) {
        // Bound as ProviderProperties binds it, so an indexed list reads the same in both places.
        this(
                allowPrivateNetworks,
                Binder.get(environment)
                        .bind("provider.storage-hosts", Bindable.listOf(String.class))
                        .orElse(List.of()),
                SystemDefaultDnsResolver.INSTANCE);
    }

    public StorageEndpointPolicy(boolean allowPrivateNetworks) {
        this(allowPrivateNetworks, Set.of(), SystemDefaultDnsResolver.INSTANCE);
    }

    /** With the provider's storage hosts named directly, as {@code provider.storage-hosts} names them. */
    public StorageEndpointPolicy(boolean allowPrivateNetworks, Collection<String> providerStorageHosts) {
        this(allowPrivateNetworks, providerStorageHosts, SystemDefaultDnsResolver.INSTANCE);
    }

    StorageEndpointPolicy(boolean allowPrivateNetworks, DnsResolver system) {
        this(allowPrivateNetworks, Set.of(), system);
    }

    StorageEndpointPolicy(boolean allowPrivateNetworks, Collection<String> providerStorageHosts, DnsResolver system) {
        this.allowPrivateNetworks = allowPrivateNetworks;
        this.providerStorageHosts = providerStorageHosts.stream()
                .map(StorageEndpointPolicy::comparableHost)
                .filter(host -> !host.isEmpty())
                .collect(Collectors.toUnmodifiableSet());
        this.resolver = allowPrivateNetworks ? system : host -> publicAddressesOf(system, host);
        this.providerStorageResolver =
                host -> isProviderStorageHost(host) ? system.resolve(host) : resolver.resolve(host);
        this.providerStorageOnlyResolver = host -> {
            if (!isProviderStorageHost(host)) {
                throw new RefusedHost(host, "it is not one of provider.storage-hosts");
            }
            return system.resolve(host);
        };
    }

    /** Host names compare without case and without the root's trailing dot. */
    private static String comparableHost(String host) {
        String trimmed = host.trim().toLowerCase(Locale.ROOT);
        return trimmed.endsWith(".") ? trimmed.substring(0, trimmed.length() - 1) : trimmed;
    }

    /**
     * Exact host names only: the provider's S3 and STS hosts are allowed on any address, but a
     * sub-domain of one, or any other host on the same private network, is still judged.
     */
    private boolean isProviderStorageHost(String host) {
        return host != null && providerStorageHosts.contains(comparableHost(host));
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

    /**
     * Resolves through the system resolver, and refuses a host when any address it has is not public.
     * Every client for a connection a user set up uses this one: the provider's storage hosts get no
     * exception here, so a user cannot point a connection of their own at a private address.
     */
    public DnsResolver dnsResolver() {
        return resolver;
    }

    /**
     * For the dedicated install's own clients to the provider's hosts (the token trade, the
     * connections the provider sets up, and bridge mode's provider lookup): those exact hosts on any
     * address, every other host judged as {@link #dnsResolver()} judges it.
     */
    public DnsResolver providerStorageDnsResolver() {
        return providerStorageResolver;
    }

    /**
     * For the token trade at the provider's STS: only the hosts in {@code provider.storage-hosts},
     * on any address. Every other host is refused, public or not, so a user's keys are never asked
     * for anywhere else.
     */
    public DnsResolver providerStorageOnlyDnsResolver() {
        return providerStorageOnlyResolver;
    }

    /**
     * Why this endpoint will not be used, or empty when it may be. A host that does not resolve yet
     * is allowed here: {@link #dnsResolver()} judges it again on every connect, so refusing it now
     * would only block a connection saved before its DNS record exists.
     */
    public Optional<String> refusal(URI uri) {
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("http") && !scheme.equals("https")) {
            return Optional.of("The service endpoint must be an http or https URL");
        }
        String host = uri.getHost();
        if (host == null || host.isBlank()) {
            return Optional.of("The service endpoint must name a host");
        }
        if (allowPrivateNetworks) {
            return Optional.empty();
        }
        try {
            resolver.resolve(host);
        } catch (RefusedHost refused) {
            return Optional.of("The service endpoint must be reachable on the public internet");
        } catch (UnknownHostException notYetResolvable) {
            // Allowed, as above.
        }
        return Optional.empty();
    }
}
