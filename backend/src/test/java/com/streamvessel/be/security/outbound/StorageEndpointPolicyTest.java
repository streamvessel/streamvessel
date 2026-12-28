package com.streamvessel.be.security.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.apache.http.conn.DnsResolver;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class StorageEndpointPolicyTest {

    private static final Map<String, String> ANSWERS = Map.of(
            "storage.example", "93.184.216.34",
            "metadata.example", "169.254.169.254",
            "split.example", "93.184.216.34,10.0.0.5",
            "localhost", "127.0.0.1",
            "s3.provider.test", "10.0.0.7",
            "sts.provider.test", "10.0.0.8",
            "admin.provider.test", "10.0.0.9",
            "bucket.s3.provider.test", "10.0.0.7");

    /** Answers from a fixed table, so no test depends on what this machine's DNS says. Literals
     *  resolve as themselves, the way the system resolver answers them, and names without case. */
    private static final DnsResolver TABLE = host -> {
        String[] addresses =
                ANSWERS.getOrDefault(host.toLowerCase(Locale.ROOT), host).split(",");
        InetAddress[] resolved = new InetAddress[addresses.length];
        for (int i = 0; i < addresses.length; i++) {
            resolved[i] = InetAddress.getByName(addresses[i]);
        }
        return resolved;
    };

    private final StorageEndpointPolicy strict = new StorageEndpointPolicy(false, TABLE);
    private final StorageEndpointPolicy permissive = new StorageEndpointPolicy(true, TABLE);
    private final StorageEndpointPolicy dedicatedInstall =
            new StorageEndpointPolicy(false, List.of("s3.provider.test", " STS.Provider.Test. "), TABLE);

    @ParameterizedTest
    @ValueSource(
            strings = {
                "http://169.254.169.254",
                "http://metadata.example/latest",
                "http://localhost:8081",
                "http://127.0.0.1:9000",
                "http://10.1.2.3",
                "http://[::1]:8080",
                "http://[::ffff:127.0.0.1]",
                // One private answer is enough: the connect could land on any of them.
                "https://split.example",
            })
    void refusesAnEndpointThatReachesANonPublicAddress(String endpoint) {
        assertThat(strict.refusal(URI.create(endpoint)))
                .contains("The service endpoint must be reachable on the public internet");
    }

    @ParameterizedTest
    @ValueSource(strings = {"https://storage.example", "http://storage.example:9000/s3"})
    void allowsAnEndpointOnThePublicInternet(String endpoint) {
        assertThat(strict.refusal(URI.create(endpoint))).isEmpty();
    }

    @Test
    void allowsAHostThatDoesNotResolveYet() {
        DnsResolver nothing = host -> {
            throw new UnknownHostException(host);
        };

        assertThat(new StorageEndpointPolicy(false, nothing).refusal(URI.create("https://not-yet.example")))
                .isEmpty();
    }

    @ParameterizedTest
    @ValueSource(strings = {"file:///etc/passwd", "ftp://storage.example", "gopher://storage.example"})
    void refusesAnythingButHttpAndHttpsEvenWhenPrivateNetworksAreAllowed(String endpoint) {
        assertThat(strict.refusal(URI.create(endpoint))).contains("The service endpoint must be an http or https URL");
        assertThat(permissive.refusal(URI.create(endpoint)))
                .contains("The service endpoint must be an http or https URL");
    }

    @Test
    void refusesAnEndpointWithNoHost() {
        assertThat(strict.refusal(URI.create("http://:9000"))).contains("The service endpoint must name a host");
    }

    @Test
    void allowsPrivateAddressesOnlyWhenConfiguredTo() {
        assertThat(permissive.refusal(URI.create("http://localhost:4566"))).isEmpty();
        assertThat(permissive.refusal(URI.create("http://169.254.169.254"))).isEmpty();
    }

    @Test
    void resolverRefusesAHostWithAnyNonPublicAddress() {
        DnsResolver resolver = strict.dnsResolver();

        assertThatThrownBy(() -> resolver.resolve("split.example"))
                .isInstanceOf(StorageEndpointPolicy.RefusedHost.class)
                .isInstanceOf(UnknownHostException.class)
                .hasMessageContaining("split.example");
        assertThatThrownBy(() -> resolver.resolve("169.254.169.254"))
                .isInstanceOf(StorageEndpointPolicy.RefusedHost.class);
    }

    // The addresses handed back are the ones the connection is made to, which is what keeps a
    // rebinding DNS answer from moving the request after it was checked.
    @Test
    void resolverReturnsTheAddressesItChecked() throws UnknownHostException {
        assertThat(strict.dnsResolver().resolve("storage.example"))
                .containsExactly(InetAddress.getByName("93.184.216.34"));
    }

    @Test
    void resolverIsTheSystemOneWhenPrivateNetworksAreAllowed() {
        assertThat(permissive.dnsResolver()).isSameAs(TABLE);
    }

    @ParameterizedTest
    @ValueSource(strings = {"s3.provider.test", "S3.Provider.Test", "sts.provider.test"})
    void theProvidersOwnClientsReachItsStorageHostsOnAPrivateAddress(String host) throws UnknownHostException {
        assertThat(dedicatedInstall.providerStorageDnsResolver().resolve(host)).isNotEmpty();
    }

    // A connection a user sets up goes through dnsResolver() and refusal(): the provider's hosts get
    // no exception there, so a user cannot reach them, or anything beside them, on a private address.
    @ParameterizedTest
    @ValueSource(strings = {"http://s3.provider.test:9000", "https://sts.provider.test"})
    void aUsersOwnConnectionCannotReachTheProvidersPrivateHosts(String endpoint) {
        assertThat(dedicatedInstall.refusal(URI.create(endpoint)))
                .contains("The service endpoint must be reachable on the public internet");
        assertThatThrownBy(() -> dedicatedInstall
                        .dnsResolver()
                        .resolve(URI.create(endpoint).getHost()))
                .isInstanceOf(StorageEndpointPolicy.RefusedHost.class);
    }

    // Only the named hosts: the provider's admin API, the metadata address or any other private
    // host is refused even to the provider's own clients.
    @ParameterizedTest
    @ValueSource(
            strings = {
                "admin.provider.test",
                "169.254.169.254",
                "localhost",
                "10.0.0.7",
                "bucket.s3.provider.test",
            })
    void theProvidersOwnClientsStillCannotReachAnyOtherPrivateHost(String host) {
        assertThatThrownBy(() -> dedicatedInstall.providerStorageDnsResolver().resolve(host))
                .isInstanceOf(StorageEndpointPolicy.RefusedHost.class);
    }

    @ParameterizedTest
    @ValueSource(strings = {"s3.provider.test", "STS.provider.test"})
    void theTokenTradeReachesTheProvidersStorageHosts(String host) throws UnknownHostException {
        assertThat(dedicatedInstall.providerStorageOnlyDnsResolver().resolve(host))
                .isNotEmpty();
    }

    // The trade hands over a token for a user's keys: any host outside the list is refused, a
    // public one too.
    @ParameterizedTest
    @ValueSource(strings = {"storage.example", "admin.provider.test", "bucket.s3.provider.test", "10.0.0.7"})
    void theTokenTradeReachesNoOtherHost(String host) {
        assertThatThrownBy(
                        () -> dedicatedInstall.providerStorageOnlyDnsResolver().resolve(host))
                .isInstanceOf(StorageEndpointPolicy.RefusedHost.class)
                .hasMessageContaining("provider.storage-hosts");
    }
}
