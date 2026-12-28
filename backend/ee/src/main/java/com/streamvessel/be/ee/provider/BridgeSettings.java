package com.streamvessel.be.ee.provider;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;
import org.springframework.util.StringUtils;

/**
 * What bridge mode reads beside {@code provider.bridge.enabled}, which {@code ProviderProperties} holds.
 * Checked at start-up while bridge mode is on ({@link EnterpriseBridgeSettingsCheck}).
 *
 * @param signer the token signer's settings
 * @param lookup how Stream Vessel reads the provider's users
 * @param signIn the console session pickup
 * @param root   whether the storage's root account signs in
 */
@ConfigurationProperties(prefix = "provider.bridge")
public record BridgeSettings(
        @DefaultValue Signer signer,
        @DefaultValue Lookup lookup,
        @DefaultValue SignIn signIn,
        @DefaultValue Root root) {

    /**
     * The storage's root account, which the storage does not list as a user
     * (ee/docs/design-notes/console-session-pickup.md). Off while {@code username} is empty, the default.
     *
     * @param username root's name in the storage (RustFS: {@code RUSTFS_ACCESS_KEY}), never its secret
     * @param policy   the one policy root's traded keys hold
     */
    public record Root(
            String username, @DefaultValue("readwrite") String policy) {

        /** Whether root signs in at all. */
        public boolean signsIn() {
            return StringUtils.hasText(username);
        }

        /** Whether {@code name} is root's, while root signs in. */
        public boolean isRoot(String name) {
            return signsIn() && username.equals(name);
        }
    }

    /**
     * Sign-in by picking up the provider console's session (ee/docs/design-notes/console-session-pickup.md).
     *
     * @param pickupPage    the absolute URL of the pickup page on the console's own origin; the only
     *                      origin the pickup endpoint accepts a request from
     * @param watcherPage   the absolute URL of the console watcher on the console's own origin: the
     *                      hidden page that tells the web app who is signed in to the console
     * @param stateLifetime how long a started sign-in may take to come back
     */
    public record SignIn(
            String pickupPage,
            String watcherPage,
            @DefaultValue("5m") Duration stateLifetime) {}

    /**
     * The token signer (ee/docs/design-notes/provider-token-signer.md).
     *
     * @param issuer        the issuer URL in every token, which the storage fetches discovery and
     *                      the JWKS from: this install's public base, then {@code /be/provider/issuer}
     * @param audience      the client id the storage registered Stream Vessel as, the token's {@code aud}
     * @param tokenLifetime how long a token lasts, at most five minutes
     * @param policyClaim   the claim naming the policies, the storage's claim name setting
     * @param keyLifetime   how long a signing key signs before the next one takes over
     * @param publishAhead  how long a new key is in the JWKS before it signs, so the storage has it
     */
    public record Signer(
            String issuer,
            String audience,
            @DefaultValue("5m") Duration tokenLifetime,
            @DefaultValue("policy") String policyClaim,
            @DefaultValue("30d") Duration keyLifetime,
            @DefaultValue("1h") Duration publishAhead) {}

    /**
     * How Stream Vessel reads the provider's users (ee/docs/design-notes/provider-lookup.md): with keys
     * it trades for a token it signs for itself, naming a read-only policy.
     *
     * @param endpoint      the provider's storage address: its admin API and STS; also the issuer
     *                      of every bridge-mode {@code user_identities} row
     * @param policy        the provider's policy the lookup's token names; it must allow only reading
     *                      users and groups
     * @param checkInterval how often the gone-user report runs
     */
    public record Lookup(
            String endpoint,
            @DefaultValue("lookup-only") String policy,
            @DefaultValue("5m") Duration checkInterval) {}
}
