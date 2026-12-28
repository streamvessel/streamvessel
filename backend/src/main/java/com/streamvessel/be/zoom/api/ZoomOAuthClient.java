package com.streamvessel.be.zoom.api;

import com.streamvessel.be.util.JsonNodes;
import com.streamvessel.be.zoom.ZoomProperties;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Zoom's token endpoint: the code exchange and the refresh, both with the app's client id and
 * secret as Basic auth. Done by hand rather than through Spring's oauth2-client, whose beans exist
 * on the server role only, while the worker refreshes too.
 */
public class ZoomOAuthClient {

    public static final URI TOKEN_URL = URI.create("https://zoom.us/oauth/token");
    public static final String AUTHORIZE_URL = "https://zoom.us/oauth/authorize";

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final RestClient client;

    public ZoomOAuthClient(RestClient client) {
        this.client = client;
    }

    public ZoomTokens exchange(ZoomProperties.App app, String code, String redirectUri, String codeVerifier) {
        MultiValueMap<String, String> form = new LinkedMultiValueMap<>();
        form.add("grant_type", "authorization_code");
        form.add("code", code);
        form.add("redirect_uri", redirectUri);
        form.add("code_verifier", codeVerifier);
        return post(app, form);
    }

    public ZoomTokens refresh(ZoomProperties.App app, String refreshToken) {
        MultiValueMap<String, String> form = new LinkedMultiValueMap<>();
        form.add("grant_type", "refresh_token");
        form.add("refresh_token", refreshToken);
        return post(app, form);
    }

    private ZoomTokens post(ZoomProperties.App app, MultiValueMap<String, String> form) {
        String basic = Base64.getEncoder()
                .encodeToString((app.clientId() + ":" + app.clientSecret()).getBytes(StandardCharsets.UTF_8));
        try {
            return client.post()
                    .uri(TOKEN_URL)
                    .header(HttpHeaders.AUTHORIZATION, "Basic " + basic)
                    .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                    .accept(MediaType.APPLICATION_JSON)
                    .body(form)
                    .exchange((request, response) -> {
                        int status = response.getStatusCode().value();
                        JsonNode body = read(response.getBody());
                        if (response.getStatusCode().is2xxSuccessful()) {
                            String access = JsonNodes.text(body.get("access_token"));
                            String refresh = JsonNodes.text(body.get("refresh_token"));
                            if (access == null || refresh == null) {
                                throw new ZoomApiException(502, null, "Zoom's token answer had no tokens");
                            }
                            return new ZoomTokens(
                                    access, refresh, body.path("expires_in").asLong(3600));
                        }
                        if ("invalid_grant".equals(JsonNodes.text(body.get("error")))) {
                            throw new ZoomInvalidGrantException("Zoom refused the grant: invalid_grant");
                        }
                        // A refused client (wrong secret, unknown app) is this server's fault, not
                        // the user's: a 502 rather than passing Zoom's 400/401 on.
                        throw new ZoomApiException(
                                status >= 500 ? status : 502,
                                JsonNodes.text(body.get("error")),
                                "Zoom's token endpoint refused the request (HTTP " + status + ")");
                    });
        } catch (RestClientException e) {
            throw new ZoomApiException("Zoom's token endpoint could not be reached", e);
        }
    }

    private static JsonNode read(InputStream in) throws IOException {
        byte[] bytes = in.readNBytes(64 * 1024);
        if (bytes.length == 0) {
            return JSON.createObjectNode();
        }
        try {
            return JSON.readTree(bytes);
        } catch (RuntimeException e) {
            return JSON.createObjectNode();
        }
    }
}
