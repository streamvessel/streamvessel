package com.streamvessel.be.zoom.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.content;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import com.streamvessel.be.zoom.ZoomProperties;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

class ZoomOAuthClientTest {

    private static final ZoomProperties.App APP = new ZoomProperties.App("client", "secret", null);
    private static final String BASIC =
            "Basic " + Base64.getEncoder().encodeToString("client:secret".getBytes(StandardCharsets.UTF_8));

    private MockRestServiceServer server;
    private ZoomOAuthClient client;

    @BeforeEach
    void setUp() {
        RestClient.Builder builder = RestClient.builder();
        server = MockRestServiceServer.bindTo(builder).build();
        client = new ZoomOAuthClient(builder.build());
    }

    @Test
    void theCodeIsExchangedWithBasicAuthAndTheVerifier() {
        server.expect(requestTo("https://zoom.us/oauth/token"))
                .andExpect(method(HttpMethod.POST))
                .andExpect(header(HttpHeaders.AUTHORIZATION, BASIC))
                .andExpect(content()
                        .formDataContains(java.util.Map.of(
                                "grant_type", "authorization_code",
                                "code", "c1",
                                "redirect_uri", "https://app.streamvessel.test/cb",
                                "code_verifier", "v1")))
                .andRespond(withSuccess(
                        "{\"access_token\":\"a\",\"refresh_token\":\"r\",\"expires_in\":3599}",
                        MediaType.APPLICATION_JSON));

        ZoomTokens tokens = client.exchange(APP, "c1", "https://app.streamvessel.test/cb", "v1");

        assertThat(tokens.accessToken()).isEqualTo("a");
        assertThat(tokens.refreshToken()).isEqualTo("r");
        assertThat(tokens.expiresInSeconds()).isEqualTo(3599);
        assertThat(tokens.toString()).doesNotContain("a\"").doesNotContain("=a,");
    }

    @Test
    void invalidGrantIsItsOwnFailure() {
        server.expect(requestTo("https://zoom.us/oauth/token"))
                .andExpect(content()
                        .formDataContains(java.util.Map.of("grant_type", "refresh_token", "refresh_token", "r0")))
                .andRespond(withStatus(HttpStatus.BAD_REQUEST)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body("{\"reason\":\"Invalid Token!\",\"error\":\"invalid_grant\"}"));

        assertThatThrownBy(() -> client.refresh(APP, "r0")).isInstanceOf(ZoomInvalidGrantException.class);
    }

    @Test
    void aRefusedClientIsABadGatewayNotTheUsersFault() {
        server.expect(requestTo("https://zoom.us/oauth/token"))
                .andRespond(withStatus(HttpStatus.UNAUTHORIZED)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body("{\"error\":\"invalid_client\"}"));

        assertThatThrownBy(() -> client.refresh(APP, "r0"))
                .isInstanceOf(ZoomApiException.class)
                .satisfies(e -> assertThat(((ZoomApiException) e).getStatus()).isEqualTo(502));
    }
}
