package com.streamvessel.be.ee.provider.signer;

import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JOSEObjectType;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import com.streamvessel.be.ee.provider.BridgeSettings;
import java.net.URI;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Collection;
import java.util.Date;
import java.util.List;
import java.util.TreeSet;
import java.util.UUID;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * Signs the token Stream Vessel trades at the storage's STS ({@code AssumeRoleWithWebIdentity}) for a
 * user's keys, in bridge mode only. Not part of the MCP authorization server, and never reached from
 * a request. See ee/docs/design-notes/provider-token-signer.md.
 */
@Slf4j
@Component
@ConditionalOnBridgeMode
public class WebIdentityTokenSigner {

    private final SigningKeyring keyring;
    private final BridgeSettings.Signer settings;
    private final Clock clock;

    public WebIdentityTokenSigner(SigningKeyring keyring, BridgeSettings bridge, Clock clock) {
        this.keyring = keyring;
        this.settings = bridge.signer();
        this.clock = clock;
        if ("http".equalsIgnoreCase(URI.create(settings.issuer()).getScheme())) {
            log.warn(
                    "The signer's issuer {} is plain http: whoever sits between the storage and this install"
                            + " can replace the JWKS and sign tokens for any user",
                    settings.issuer());
        }
    }

    /**
     * Signs a token for {@code subject} naming {@code policies}.
     *
     * @param subject  the user's name in the storage, the token's {@code sub}
     * @param policies the policy names to grant, as the storage names them; the caller chooses them
     *                 (for a user, their direct policies and those of their enabled groups). The
     *                 storage grants exactly these, and refuses the whole trade when one does not
     *                 exist, so name only policies just read from it.
     * @param purpose  why, for the log
     * @throws IllegalArgumentException for a blank subject, no purpose, no policies, a null or blank
     *                                  policy, or control characters in the subject or a policy
     */
    public SignedToken sign(String subject, Collection<String> policies, TokenPurpose purpose) {
        if (subject == null || subject.isBlank()) {
            throw new IllegalArgumentException("A token needs a subject");
        }
        requirePrintable(subject);
        if (purpose == null) {
            throw new IllegalArgumentException("A token needs a purpose");
        }
        List<String> named = policyNames(policies);
        // Whole seconds, as iat and exp are written, so expiresAt is the token's real expiry.
        Instant now = clock.instant().truncatedTo(ChronoUnit.SECONDS);
        Instant expiresAt = now.plus(settings.tokenLifetime());
        String tokenId = UUID.randomUUID().toString();
        JWTClaimsSet claims = new JWTClaimsSet.Builder()
                .issuer(settings.issuer())
                .subject(subject)
                .audience(settings.audience())
                .issueTime(Date.from(now))
                .expirationTime(Date.from(expiresAt))
                .jwtID(tokenId)
                .claim(settings.policyClaim(), named)
                .build();
        RSAKey signingKey = keyring.signingKey();
        String token = sign(claims, signingKey);
        log.info(
                "Signed a web identity token: subject={}, policies={}, jti={}, purpose={}, key={}, expires={}",
                subject,
                named,
                tokenId,
                purpose,
                signingKey.getKeyID(),
                expiresAt);
        return new SignedToken(token, tokenId, expiresAt);
    }

    /** The compact JWS of {@code claims}, RS256 with {@code key}'s id in the header. */
    static String sign(JWTClaimsSet claims, RSAKey key) {
        SignedJWT token = new SignedJWT(
                new JWSHeader.Builder(JWSAlgorithm.RS256)
                        .keyID(key.getKeyID())
                        .type(JOSEObjectType.JWT)
                        .build(),
                claims);
        try {
            token.sign(new RSASSASigner(key));
        } catch (JOSEException failed) {
            throw new IllegalStateException("Unable to sign a token", failed);
        }
        return token.serialize();
    }

    /** No control characters: the subject and policies go into the log line. */
    private static void requirePrintable(String value) {
        if (value.chars().anyMatch(Character::isISOControl)) {
            throw new IllegalArgumentException("A token's subject and policies cannot hold control characters");
        }
    }

    private static List<String> policyNames(Collection<String> policies) {
        if (policies == null || policies.isEmpty()) {
            throw new IllegalArgumentException("A token needs at least one policy");
        }
        TreeSet<String> named = new TreeSet<>();
        for (String policy : policies) {
            if (policy == null) {
                throw new IllegalArgumentException("A token cannot name a null policy");
            }
            requirePrintable(policy);
            if (policy.isBlank()) {
                throw new IllegalArgumentException("A token cannot name a blank policy");
            }
            named.add(policy);
        }
        return List.copyOf(named);
    }
}
