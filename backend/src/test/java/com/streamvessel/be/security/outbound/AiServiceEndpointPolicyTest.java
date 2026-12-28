package com.streamvessel.be.security.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.net.InetAddress;
import java.net.URI;
import java.util.List;
import org.apache.http.conn.DnsResolver;
import org.junit.jupiter.api.Test;

class AiServiceEndpointPolicyTest {

    /** Answers every host with the one address given, as a hostile DNS record would. */
    private static DnsResolver resolvingTo(String address) {
        return host -> new InetAddress[] {InetAddress.getByName(address)};
    }

    @Test
    void aHostOnAPrivateAddressIsRefusedOnEveryConnect() {
        var policy = new AiServiceEndpointPolicy(List.of(), resolvingTo("10.0.0.5"));

        assertThatThrownBy(() -> policy.dnsResolver().resolve("ai.example.com"))
                .isInstanceOf(AiServiceEndpointPolicy.RefusedHost.class);
        assertThat(policy.refusal(URI.create("https://ai.example.com/v1")))
                .contains("The AI service URL must be reachable on the public internet");
    }

    @Test
    void aPublicHttpsUrlIsAllowed() throws Exception {
        var policy = new AiServiceEndpointPolicy(List.of(), resolvingTo("8.8.8.8"));

        assertThat(policy.refusal(URI.create("https://ai.example.com/v1"))).isEmpty();
        assertThat(policy.dnsResolver().resolve("ai.example.com")).hasSize(1);
    }

    @Test
    void plainHttpAndCredentialsInTheUrlAreRefused() {
        var policy = new AiServiceEndpointPolicy(List.of(), resolvingTo("8.8.8.8"));

        assertThat(policy.refusal(URI.create("http://ai.example.com/v1"))).isPresent();
        assertThat(policy.refusal(URI.create("https://user:pass@ai.example.com/v1")))
                .isPresent();
        assertThat(policy.refusal(URI.create("file:///etc/passwd"))).isPresent();
    }

    @Test
    void aNamedPrivateHostMayUseAnyAddressAndPlainHttp() throws Exception {
        var policy = new AiServiceEndpointPolicy(List.of("vllm.internal"), resolvingTo("10.0.0.5"));

        assertThat(policy.refusal(URI.create("http://vllm.internal:8000/v1"))).isEmpty();
        assertThat(policy.dnsResolver().resolve("VLLM.internal.")).hasSize(1);
        assertThatThrownBy(() -> policy.dnsResolver().resolve("other.internal"))
                .isInstanceOf(AiServiceEndpointPolicy.RefusedHost.class);
    }
}
