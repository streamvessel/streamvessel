package com.streamvessel.be.security.otp;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Builds the emailed sign-in link from configuration only.
 *
 * <p>Deliberately takes no request: {@code server.tomcat.remoteip.*} makes {@code baseUrl} follow
 * {@code X-Forwarded-Host}, so deriving the link from the request would let a forged Host put an
 * attacker's domain in a victim's login email.
 *
 * <p>The token rides in the URL <em>fragment</em>, which browsers never put on the wire — out of
 * the static host's access logs and out of {@code Referer}. The path is a real SPA route (path
 * routing, so the static host must serve {@code /login/verify}) which verifies by POST, leaving an
 * email scanner's GET on the app shell with nothing to consume.
 */
@Component
public class MagicLinkBuilder {

    private final String baseUrl;

    public MagicLinkBuilder(@Value("${app.front-end.base-url}") String baseUrl) {
        this.baseUrl = baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) : baseUrl;
    }

    public String buildLoginLink(String token) {
        return baseUrl + "/login/verify#token=" + URLEncoder.encode(token, StandardCharsets.UTF_8);
    }
}
