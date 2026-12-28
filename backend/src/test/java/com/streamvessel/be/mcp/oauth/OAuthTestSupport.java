package com.streamvessel.be.mcp.oauth;

import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.Sha256;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.oauth2.core.user.DefaultOAuth2User;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.web.util.UriComponentsBuilder;

/** What both OAuth flow tests compute the way a client would. */
public final class OAuthTestSupport {

    private OAuthTestSupport() {}

    /** A browser session signed in with Google as {@code email}. */
    public static MockHttpSession signedInSession(String email) {
        var authorities = List.of(new SimpleGrantedAuthority("OAUTH2_USER"));
        var principal = new DefaultOAuth2User(authorities, Map.of("email", email, "email_verified", true), "email");
        SecurityContext securityContext = SecurityContextHolder.createEmptyContext();
        securityContext.setAuthentication(new OAuth2AuthenticationToken(principal, authorities, "google"));
        MockHttpSession session = new MockHttpSession();
        session.setAttribute(HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY, securityContext);
        return session;
    }

    /** The S256 PKCE challenge for a verifier. */
    public static String challengeOf(String verifier) {
        return Base64Url.encode(Sha256.bytes(verifier));
    }

    /** A redirect's query parameters, decoded. */
    public static Map<String, String> query(URI uri) {
        Map<String, String> out = new HashMap<>();
        UriComponentsBuilder.fromUri(uri)
                .build()
                .getQueryParams()
                .toSingleValueMap()
                .forEach((k, v) -> out.put(k, URLDecoder.decode(v, StandardCharsets.UTF_8)));
        return out;
    }
}
