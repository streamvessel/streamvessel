package com.streamvessel.be.ee.mcp.oauth;

import static com.streamvessel.be.mcp.oauth.OAuthTestSupport.challengeOf;
import static com.streamvessel.be.mcp.oauth.OAuthTestSupport.query;
import static com.streamvessel.be.mcp.oauth.OAuthTestSupport.signedInSession;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jwt.SignedJWT;
import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.ee.provider.signer.IssuerController;
import com.streamvessel.be.ee.provider.signer.WebIdentityTokenSigner;
import com.streamvessel.be.mcp.oauth.McpAuthorizationServerConfig;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.util.Base64Url;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.text.ParseException;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.server.authorization.token.JwtGenerator;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.aot.DisabledInAotMode;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import org.springframework.web.util.UriComponentsBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * The bridge-mode token signer and the MCP authorization server in one install: no MCP OAuth client
 * can get a token signed with the signer's key. The authorization server finds no JWK source
 * or JWT encoder to sign with, publishes no key, and a whole MCP connection, refresh included,
 * hands out only opaque tokens.
 */
@SpringBootTest(classes = StreamVesselApplication.class, properties = "app.mcp.enabled=true")
@ActiveProfiles({"server", "dedicated-install"})
@DirtiesContext
@DisabledInAotMode
class McpOAuthBesideTokenSignerTest {

    private static final String CALLBACK = "https://claude.ai/api/mcp/auth_callback";

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private UserRepository users;

    private final ObjectMapper json = new ObjectMapper();
    private MockMvc mvc;
    private MockHttpSession session;

    @BeforeEach
    void signIn() {
        mvc = MockMvcBuilders.webAppContextSetup(context)
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build();
        String email = "beside-signer-" + UUID.randomUUID() + "@example.com";
        User user = new User();
        user.setEmail(email);
        user.setAcceptedTermsOfService(true);
        users.save(user);
        session = signedInSession(email);
    }

    @Test
    void theSignerIsOnAndTheAuthorizationServerHasNothingToSignWith() {
        assertThat(context.getBeanNamesForType(WebIdentityTokenSigner.class)).hasSize(1);
        // The authorization server signs JWTs only with a JWKSource, JwtEncoder or JwtGenerator bean.
        assertThat(context.getBeanNamesForType(com.nimbusds.jose.jwk.source.JWKSource.class))
                .isEmpty();
        assertThat(context.getBeanNamesForType(JwtEncoder.class)).isEmpty();
        assertThat(context.getBeanNamesForType(JwtGenerator.class)).isEmpty();
    }

    @Test
    void theAuthorizationServerPublishesNoKey() throws Exception {
        JsonNode metadata = json.readTree(mvc.perform(get(McpAuthorizationServerConfig.METADATA))
                .andReturn()
                .getResponse()
                .getContentAsString());
        assertThat(metadata.path("issuer").asString()).isNotBlank();
        assertThat(metadata.has("jwks_uri")).isFalse();

        MockHttpServletResponse jwks =
                mvc.perform(get("/oauth/jwks")).andReturn().getResponse();
        assertThat(jwks.getStatus()).isNotEqualTo(200);
        assertThat(mvc.perform(get("/.well-known/openid-configuration"))
                        .andReturn()
                        .getResponse()
                        .getStatus())
                .isNotEqualTo(200);
    }

    @Test
    void aWholeMcpConnectionGetsOnlyOpaqueTokens() throws Exception {
        String clientId = register();
        String verifier = Base64Url.encode(UUID.randomUUID().toString().getBytes(StandardCharsets.UTF_8))
                + Base64Url.encode(UUID.randomUUID().toString().getBytes(StandardCharsets.UTF_8));
        String code = approve(clientId, consentState(clientId, verifier));

        JsonNode issued = token(Map.of(
                "grant_type", "authorization_code",
                "code", code,
                "redirect_uri", CALLBACK,
                "client_id", clientId,
                "code_verifier", verifier));
        JsonNode refreshed = token(Map.of(
                "grant_type",
                "refresh_token",
                "refresh_token",
                issued.path("refresh_token").asString(),
                "client_id",
                clientId));

        List<String> handedOut = List.of(
                issued.path("access_token").asString(),
                issued.path("refresh_token").asString(),
                refreshed.path("access_token").asString(),
                refreshed.path("refresh_token").asString());
        assertThat(issued.has("id_token")).isFalse();
        assertThat(refreshed.has("id_token")).isFalse();
        JWKSet signerKeys = JWKSet.parse(mvc.perform(get(IssuerController.JWKS))
                .andReturn()
                .getResponse()
                .getContentAsString());
        assertThat(signerKeys.getKeys()).isNotEmpty();
        for (String token : handedOut) {
            assertThat(token).matches("svmcp[ar]_[A-Za-z0-9_-]+");
            assertThatThrownBy(() -> SignedJWT.parse(token)).isInstanceOf(ParseException.class);
            for (var key : signerKeys.getKeys()) {
                assertThat(token).doesNotContain(key.getKeyID());
            }
        }
    }

    @Test
    void noOtherGrantGetsAToken() throws Exception {
        String clientId = register();
        for (String grant : List.of(
                "client_credentials",
                "urn:ietf:params:oauth:grant-type:jwt-bearer",
                "urn:ietf:params:oauth:grant-type:token-exchange",
                "urn:ietf:params:oauth:grant-type:device_code")) {
            MockHttpServletResponse response = mvc.perform(post("/oauth/token")
                            .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                            .param("grant_type", grant)
                            .param("client_id", clientId))
                    .andReturn()
                    .getResponse();
            assertThat(response.getStatus()).as(grant).isNotEqualTo(200);
            assertThat(response.getContentAsString()).as(grant).doesNotContain("access_token");
        }
    }

    private String register() throws Exception {
        MockHttpServletResponse response = mvc.perform(post("/oauth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"client_name\":\"Claude\",\"redirect_uris\":[\"" + CALLBACK + "\"],"
                                + "\"grant_types\":[\"authorization_code\",\"refresh_token\"],"
                                + "\"response_types\":[\"code\"],\"token_endpoint_auth_method\":\"none\"}"))
                .andReturn()
                .getResponse();
        assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(201);
        return json.readTree(response.getContentAsString()).path("client_id").asString();
    }

    /** Authorize as the signed-in user and follow the bounce to the consent page; its state. */
    private String consentState(String clientId, String verifier) throws Exception {
        String authorize = UriComponentsBuilder.fromPath("/oauth/authorize")
                .queryParam("response_type", "code")
                .queryParam("client_id", clientId)
                .queryParam("redirect_uri", CALLBACK)
                .queryParam("scope", "mcp:read")
                .queryParam("state", "client-state")
                .queryParam("code_challenge", challengeOf(verifier))
                .queryParam("code_challenge_method", "S256")
                .encode()
                .build()
                .toUriString();
        MockHttpServletResponse toConsent = mvc.perform(
                        get(URI.create(authorize)).session(session))
                .andReturn()
                .getResponse();
        assertThat(toConsent.getStatus()).as(toConsent.getContentAsString()).isEqualTo(302);
        MockHttpServletResponse bounced = mvc.perform(get(URI.create(toConsent.getHeader(HttpHeaders.LOCATION)))
                        .session(session))
                .andReturn()
                .getResponse();
        assertThat(bounced.getStatus()).isEqualTo(302);
        return query(URI.create(bounced.getHeader(HttpHeaders.LOCATION))).get("state");
    }

    private String approve(String clientId, String state) throws Exception {
        MockHttpServletResponse back = mvc.perform(post("/oauth/authorize")
                        .session(session)
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .param("client_id", clientId)
                        .param("state", state)
                        .param("scope", "mcp:read")
                        .param("expires_in_days", "30"))
                .andReturn()
                .getResponse();
        assertThat(back.getStatus()).as(back.getContentAsString()).isEqualTo(302);
        return query(URI.create(back.getHeader(HttpHeaders.LOCATION))).get("code");
    }

    private JsonNode token(Map<String, String> form) throws Exception {
        var request = post("/oauth/token").contentType(MediaType.APPLICATION_FORM_URLENCODED);
        form.forEach(request::param);
        MockHttpServletResponse response = mvc.perform(request).andReturn().getResponse();
        assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(200);
        return json.readTree(response.getContentAsString());
    }
}
