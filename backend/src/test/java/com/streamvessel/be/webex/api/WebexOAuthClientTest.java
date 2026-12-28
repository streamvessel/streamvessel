package com.streamvessel.be.webex.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.content;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import com.streamvessel.be.webex.WebexProperties;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

class WebexOAuthClientTest {

    private static final String TOKENS = "{\"access_token\":\"a\",\"refresh_token\":\"r\",\"expires_in\":1209599}";

    private MockRestServiceServer server;
    private WebexOAuthClient client;

    @BeforeEach
    void setUp() {
        RestClient.Builder builder = RestClient.builder();
        server = MockRestServiceServer.bindTo(builder).build();
        client = new WebexOAuthClient(builder.build(), new WebexProperties("client", "secret", List.of(), null, null));
    }

    @Test
    void theCodeIsExchangedWithTheIntegrationsClientIdAndSecret() {
        server.expect(requestTo(WebexOAuthClient.TOKEN_URL))
                .andExpect(method(HttpMethod.POST))
                .andExpect(content()
                        .formDataContains(Map.of(
                                "client_id", "client",
                                "client_secret", "secret",
                                "grant_type", "authorization_code",
                                "code", "c1",
                                "redirect_uri", "https://app.streamvessel.test/cb",
                                "code_verifier", "v1")))
                .andRespond(withSuccess(TOKENS, MediaType.APPLICATION_JSON));

        WebexTokens tokens = client.exchange("c1", "https://app.streamvessel.test/cb", "v1");

        assertThat(tokens.accessToken()).isEqualTo("a");
        server.verify();
    }

    @Test
    void aRefreshUsesTheSameClientIdAndSecret() {
        server.expect(requestTo(WebexOAuthClient.TOKEN_URL))
                .andExpect(content()
                        .formDataContains(Map.of(
                                "client_id", "client",
                                "client_secret", "secret",
                                "grant_type", "refresh_token",
                                "refresh_token", "r1")))
                .andRespond(withSuccess(TOKENS, MediaType.APPLICATION_JSON));

        assertThat(client.refresh("r1").accessToken()).isEqualTo("a");
        server.verify();
    }
}
