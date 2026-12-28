package com.streamvessel.be.ee.provider;

import com.streamvessel.be.ee.ConditionalOnEnterprise;
import com.streamvessel.be.ee.provider.signer.IssuerController;
import com.streamvessel.be.provider.BridgeSettingsCheck;
import com.streamvessel.be.provider.DedicatedInstallCheck;
import com.streamvessel.be.provider.ProviderProperties;
import java.net.URI;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;

/** Refuses a bridge-mode setting that is missing, unsafe or would not do what it says. */
@Component
@ConditionalOnEnterprise
@EnableConfigurationProperties(BridgeSettings.class)
public class EnterpriseBridgeSettingsCheck implements BridgeSettingsCheck {

    /** The longest a signed token may last. */
    private static final Duration MAX_TOKEN_LIFETIME = Duration.ofMinutes(5);

    /** Tokens carry whole seconds. */
    private static final Duration MIN_TOKEN_LIFETIME = Duration.ofSeconds(1);

    /** A minute for clocks apart, on top of the storage's JWKS refresh cooldown; see provider-token-signer.md. */
    private static final Duration CLOCK_SKEW = Duration.ofMinutes(1);

    /**
     * Claims the signer writes itself, and {@code groups}: a name there that matches a storage group
     * grants that group's own policies.
     */
    private static final Set<String> RESERVED_CLAIMS =
            Set.of("iss", "sub", "aud", "exp", "nbf", "iat", "jti", "groups");

    private final BridgeSettings settings;
    private final ProviderStorageFacts storageFacts;

    public EnterpriseBridgeSettingsCheck(BridgeSettings settings, ProviderStorageFacts storageFacts) {
        this.settings = settings;
        this.storageFacts = storageFacts;
    }

    @Override
    public void check(ProviderProperties provider, List<String> problems) {
        checkSigner(settings.signer(), storageFacts, problems);
        requireLookup(settings.lookup(), provider.storageHosts(), problems);
        checkSignIn(settings.signIn(), problems);
        checkRoot(settings.root(), problems);
    }

    private static void checkSigner(
            BridgeSettings.Signer signer, ProviderStorageFacts storageFacts, List<String> problems) {
        Duration minPublishAhead = storageFacts.jwksRefreshCooldown().plus(CLOCK_SKEW);
        if (!isIssuerUrl(signer.issuer())) {
            problems.add("provider.bridge.signer.issuer must be an absolute http or https URL with no query,"
                    + " fragment or surrounding space, whose path ends in " + IssuerController.ISSUER_PATH
                    + " (this install's public base, then /be" + IssuerController.ISSUER_PATH + "); got '"
                    + signer.issuer() + "'");
        }
        if (!StringUtils.hasText(signer.audience())) {
            problems.add("provider.bridge.signer.audience must name the client id the storage registered"
                    + " Stream Vessel as");
        }
        if (signer.tokenLifetime() == null
                || signer.tokenLifetime().compareTo(MIN_TOKEN_LIFETIME) < 0
                || signer.tokenLifetime().compareTo(MAX_TOKEN_LIFETIME) > 0) {
            problems.add("provider.bridge.signer.token-lifetime must be at least a second and at most five minutes;"
                    + " got " + signer.tokenLifetime());
        }
        if (!StringUtils.hasText(signer.policyClaim()) || RESERVED_CLAIMS.contains(signer.policyClaim())) {
            problems.add("provider.bridge.signer.policy-claim must name the claim the storage reads policies from,"
                    + " not one of " + new TreeSet<>(RESERVED_CLAIMS) + "; got '" + signer.policyClaim() + "'");
        }
        if (!isPositive(signer.keyLifetime())
                || signer.publishAhead() == null
                || signer.publishAhead().compareTo(minPublishAhead) < 0
                || signer.publishAhead().compareTo(signer.keyLifetime()) >= 0) {
            problems.add("provider.bridge.signer.publish-ahead must be at least " + minPublishAhead.toSeconds()
                    + " seconds and shorter than provider.bridge.signer.key-lifetime; got " + signer.publishAhead()
                    + " and "
                    + signer.keyLifetime());
        }
    }

    private static boolean isPositive(Duration duration) {
        return duration != null && duration.isPositive();
    }

    private static boolean isIssuerUrl(String value) {
        // Used as written in every token and in jwks_uri, so no surrounding space either.
        return value != null
                && value.equals(value.strip())
                && baseUrl(value)
                        .filter(uri -> uri.getPath().endsWith(IssuerController.ISSUER_PATH))
                        .isPresent();
    }

    /** {@code value} as a {@link DedicatedInstallCheck#webUrl} with no query or fragment, so paths can be appended to it. */
    private static Optional<URI> baseUrl(String value) {
        return DedicatedInstallCheck.webUrl(value)
                .filter(uri -> uri.getRawQuery() == null && uri.getRawFragment() == null);
    }

    /** Without the lookup no trade can be checked, so bridge mode would refuse every one. */
    private static void requireLookup(BridgeSettings.Lookup lookup, List<String> storageHosts, List<String> problems) {
        if (!StringUtils.hasText(lookup.endpoint())) {
            problems.add("bridge mode needs the provider's storage address in provider.bridge.lookup.endpoint");
        } else if (baseUrl(lookup.endpoint()).isEmpty()) {
            problems.add("provider.bridge.lookup.endpoint must be an absolute http or https URL with no query or"
                    + " fragment; got '" + lookup.endpoint() + "'");
        } else if (!isListed(URI.create(lookup.endpoint().trim()).getHost(), storageHosts)) {
            // The lookup's token is traded only at a listed host, as a user's is.
            problems.add("provider.bridge.lookup.endpoint's host must be one of provider.storage-hosts, where"
                    + " its token is traded; got '" + lookup.endpoint() + "'");
        }
        if (!StringUtils.hasText(lookup.policy())) {
            problems.add(
                    "bridge mode needs the provider's read-only lookup policy name in provider.bridge.lookup.policy");
        }
        if (!isPositive(lookup.checkInterval())) {
            problems.add("provider.bridge.lookup.check-interval must be more than zero; got " + lookup.checkInterval());
        }
    }

    /** Both are used as written, so a stray space would fail every root sign-in or trade without saying why. */
    private static void checkRoot(BridgeSettings.Root root, List<String> problems) {
        if (!root.signsIn()) {
            return;
        }
        if (!isExactName(root.username())) {
            problems.add("provider.bridge.root.username must be root's name exactly, with no surrounding space or"
                    + " control characters");
        }
        if (!StringUtils.hasText(root.policy()) || !isExactName(root.policy())) {
            problems.add("provider.bridge.root.policy must name the policy root's keys hold exactly, with no"
                    + " surrounding space or control characters, while provider.bridge.root.username is set");
        }
    }

    private static boolean isExactName(String value) {
        return value.equals(value.strip()) && value.chars().noneMatch(Character::isISOControl);
    }

    /** Compared as the endpoint policy compares them: no case, no trailing dot. */
    private static boolean isListed(String host, List<String> storageHosts) {
        return host != null
                && storageHosts.stream()
                        .map(listed -> StringUtils.trimTrailingCharacter(listed.trim(), '.'))
                        .anyMatch(listed -> listed.equalsIgnoreCase(host));
    }

    /**
     * Without the pickup page nobody can sign in; its origin is the only one the pickup accepts.
     * Without the console watcher the web app treats every user as signed out of the console.
     */
    private static void checkSignIn(BridgeSettings.SignIn signIn, List<String> problems) {
        requireConsolePage("pickup-page", "PICKUP_PAGE", "the console's pickup page", signIn.pickupPage(), problems);
        requireConsolePage("watcher-page", "WATCHER_PAGE", "the console watcher", signIn.watcherPage(), problems);
        if (signIn.stateLifetime() == null
                || signIn.stateLifetime().compareTo(Duration.ofSeconds(30)) < 0
                || signIn.stateLifetime().compareTo(Duration.ofMinutes(10)) > 0) {
            problems.add("provider.bridge.sign-in.state-lifetime must be from 30 seconds to 10 minutes; got "
                    + signIn.stateLifetime());
        }
    }

    /** A page on the console's origin: an absolute http(s) URL with no query, fragment or user info. */
    private static void requireConsolePage(
            String key, String envKey, String what, String value, List<String> problems) {
        String property = "provider.bridge.sign-in." + key;
        if (!StringUtils.hasText(value)) {
            problems.add("bridge mode needs " + what + " in " + property + " (PROVIDER_BRIDGE_SIGN_IN_" + envKey + ")");
        } else if (baseUrl(value).filter(uri -> uri.getRawUserInfo() == null).isEmpty()) {
            // The pickup's state is added as the fragment, so a page must have none of its own.
            problems.add(property + " must be an absolute http or https URL with no query, fragment or user info;"
                    + " got '" + value + "'");
        }
    }
}
