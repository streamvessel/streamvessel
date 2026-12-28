package com.streamvessel.be.ee.provider.signer;

import com.streamvessel.be.ee.provider.BridgeSettings;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * The signer's issuer, as the storage reads it: a discovery document and the JWKS, and nothing
 * else. It issues no token; tokens are signed only by {@link WebIdentityTokenSigner}. Server role
 * only, since the worker serves no HTTP API; the worker still signs.
 */
@RestController
@Profile("server")
@ConditionalOnBridgeMode
public class IssuerController {

    /** Where this install serves the issuer, under the context path. */
    public static final String ISSUER_PATH = "/provider/issuer";

    public static final String DISCOVERY_DOCUMENT = "/.well-known/openid-configuration";
    private static final String JWKS_DOCUMENT = "/jwks";

    public static final String DISCOVERY = ISSUER_PATH + DISCOVERY_DOCUMENT;
    public static final String JWKS = ISSUER_PATH + JWKS_DOCUMENT;

    private final SigningKeyring keyring;
    private final String issuer;

    public IssuerController(SigningKeyring keyring, BridgeSettings bridge) {
        this.keyring = keyring;
        this.issuer = bridge.signer().issuer();
    }

    @GetMapping(value = DISCOVERY, produces = MediaType.APPLICATION_JSON_VALUE)
    public Map<String, Object> discovery() {
        Map<String, Object> document = new LinkedHashMap<>();
        document.put("issuer", issuer);
        document.put("jwks_uri", issuer + JWKS_DOCUMENT);
        document.put("response_types_supported", List.of("id_token"));
        document.put("subject_types_supported", List.of("public"));
        document.put("id_token_signing_alg_values_supported", List.of("RS256"));
        return document;
    }

    @GetMapping(value = JWKS, produces = MediaType.APPLICATION_JSON_VALUE)
    public Map<String, Object> jwks() {
        return keyring.published().toJSONObject(true);
    }
}
