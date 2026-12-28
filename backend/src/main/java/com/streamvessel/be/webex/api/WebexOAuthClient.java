package com.streamvessel.be.webex.api;

import com.streamvessel.be.util.JsonNodes;
import com.streamvessel.be.webex.WebexProperties;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import org.springframework.http.MediaType;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Webex's token endpoint: the code exchange and the refresh, the client id and secret in the form
 * as Webex takes them. By hand rather than through Spring's oauth2-client, whose beans exist on the
 * server role only, while the worker refreshes too.
 */
public class WebexOAuthClient {

    public static final URI TOKEN_URL = URI.create("https://webexapis.com/v1/access_token");
    public static final String AUTHORIZE_URL = "https://webexapis.com/v1/authorize";

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final RestClient client;
    private final WebexProperties properties;

    public WebexOAuthClient(RestClient client, WebexProperties properties) {
        this.client = client;
        this.properties = properties;
    }

    public WebexTokens exchange(String code, String redirectUri, String codeVerifier) {
        MultiValueMap<String, String> form = form();
        form.add("grant_type", "authorization_code");
        form.add("code", code);
        form.add("redirect_uri", redirectUri);
        form.add("code_verifier", codeVerifier);
        return post(form, true);
    }

    public WebexTokens refresh(String refreshToken) {
        MultiValueMap<String, String> form = form();
        form.add("grant_type", "refresh_token");
        form.add("refresh_token", refreshToken);
        return post(form, false);
    }

    private MultiValueMap<String, String> form() {
        MultiValueMap<String, String> form = new LinkedMultiValueMap<>();
        form.add("client_id", properties.clientId());
        form.add("client_secret", properties.clientSecret());
        return form;
    }

    private WebexTokens post(MultiValueMap<String, String> form, boolean refreshRequired) {
        try {
            return client.post()
                    .uri(TOKEN_URL)
                    .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                    .accept(MediaType.APPLICATION_JSON)
                    .body(form)
                    .exchange((request, response) -> {
                        int status = response.getStatusCode().value();
                        JsonNode body = read(response.getBody());
                        if (response.getStatusCode().is2xxSuccessful()) {
                            String access = JsonNodes.text(body.get("access_token"));
                            String refresh = JsonNodes.text(body.get("refresh_token"));
                            if (access == null || (refreshRequired && refresh == null)) {
                                throw new WebexApiException(502, null, "Webex's token answer had no tokens");
                            }
                            return new WebexTokens(
                                    access, refresh, body.path("expires_in").asLong(14 * 24 * 3600));
                        }
                        // Webex answers a spent, expired or revoked grant with 400 invalid_grant, and
                        // some deployments with 401 and no error field.
                        String error = JsonNodes.text(body.get("error"));
                        if ("invalid_grant".equals(error) || (status == 401 && error == null)) {
                            throw new WebexInvalidGrantException("Webex refused the grant: " + status);
                        }
                        // A refused client (wrong secret, unknown integration) is this server's fault,
                        // not the user's: a 502 rather than passing Webex's 400 on.
                        throw new WebexApiException(
                                status >= 500 ? status : 502,
                                response.getHeaders().getFirst("trackingid"),
                                "Webex's token endpoint refused the request (HTTP " + status + ")");
                    });
        } catch (RestClientException e) {
            throw new WebexApiException("Webex's token endpoint could not be reached", e);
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
