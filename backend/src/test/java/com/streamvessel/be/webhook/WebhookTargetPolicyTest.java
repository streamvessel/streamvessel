package com.streamvessel.be.webhook;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.webhook.dto.WebhookErrorCode;
import java.net.InetAddress;
import java.net.UnknownHostException;
import org.junit.jupiter.api.Test;

class WebhookTargetPolicyTest {

    private static final byte[] PUBLIC = {8, 8, 8, 8};
    private static final byte[] PRIVATE = {10, 0, 0, 7};

    private static WebhookTargetPolicy resolvingTo(byte[] address) {
        return new WebhookTargetPolicy(host -> new InetAddress[] {InetAddress.getByAddress(host, address)}, false);
    }

    private static WebhookErrorCode refusal(WebhookTargetPolicy policy, String url) {
        try {
            policy.check(url);
        } catch (WebhookException e) {
            return e.getCode();
        }
        throw new AssertionError("accepted " + url);
    }

    @Test
    void anHttpsAddressOnAPublicHostIsAcceptedWithItsHostLowercased() {
        WebhookTarget target = resolvingTo(PUBLIC).check(" https://Hooks.Example.test/thumbs?x=1 ");

        assertThat(target.url()).isEqualTo("https://Hooks.Example.test/thumbs?x=1");
        assertThat(target.host()).isEqualTo("hooks.example.test");
    }

    @Test
    void thePortIsPartOfTheHostUnlessItIs443() {
        assertThat(resolvingTo(PUBLIC).check("https://a.test:443/x").host()).isEqualTo("a.test");
        assertThat(resolvingTo(PUBLIC).check("https://a.test:8443/x").host()).isEqualTo("a.test:8443");
    }

    @Test
    void anAddressThatIsNotPlainHttpsIsInvalid() {
        WebhookTargetPolicy policy = resolvingTo(PUBLIC);

        assertThat(refusal(policy, "http://a.test/x")).isEqualTo(WebhookErrorCode.TargetUrlInvalid);
        assertThat(refusal(policy, "https:///x")).isEqualTo(WebhookErrorCode.TargetUrlInvalid);
        assertThat(refusal(policy, "https://user:pw@a.test/x")) // gitleaks:allow
                .isEqualTo(WebhookErrorCode.TargetUrlInvalid);
        assertThat(refusal(policy, "https://a.test/x#frag")).isEqualTo(WebhookErrorCode.TargetUrlInvalid);
        assertThat(refusal(policy, "https://a test/")).isEqualTo(WebhookErrorCode.TargetUrlInvalid);
    }

    @Test
    void aHostResolvingToAnyNonPublicAddressIsRefused() {
        assertThat(refusal(resolvingTo(PRIVATE), "https://a.test/x")).isEqualTo(WebhookErrorCode.PrivateAddress);
        assertThat(refusal(new WebhookTargetPolicy(InetAddress::getAllByName, false), "https://127.0.0.1/x"))
                .isEqualTo(WebhookErrorCode.PrivateAddress);
        WebhookTargetPolicy mixed = new WebhookTargetPolicy(
                host -> new InetAddress[] {
                    InetAddress.getByAddress(host, PUBLIC), InetAddress.getByAddress(host, PRIVATE)
                },
                false);
        assertThat(refusal(mixed, "https://a.test/x")).isEqualTo(WebhookErrorCode.PrivateAddress);
    }

    @Test
    void aHostThatDoesNotResolveIsInvalid() {
        WebhookTargetPolicy policy = new WebhookTargetPolicy(
                host -> {
                    throw new UnknownHostException(host);
                },
                false);

        assertThat(refusal(policy, "https://nowhere.test/x")).isEqualTo(WebhookErrorCode.TargetUrlInvalid);
    }

    @Test
    void theSelfHostedFlagLiftsOnlyTheAddressCheck() {
        WebhookTargetPolicy policy = new WebhookTargetPolicy(
                host -> {
                    throw new AssertionError("must not resolve");
                },
                true);

        assertThat(policy.check("https://10.0.0.7/x").host()).isEqualTo("10.0.0.7");
        assertThatThrownBy(() -> policy.check("http://10.0.0.7/x")).isInstanceOf(WebhookException.class);
    }

    @Test
    void aTypedHostIsKeyedAsAUrlsHostIs() {
        assertThat(WebhookTargetPolicy.normalizeHost(" Hooks.Example.test:443 "))
                .isEqualTo("hooks.example.test");
        assertThat(WebhookTargetPolicy.normalizeHost("hooks.example.test:8443")).isEqualTo("hooks.example.test:8443");
    }
}
