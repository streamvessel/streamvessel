package com.streamvessel.be.mcp.oauth;

import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static com.streamvessel.be.mcp.oauth.OAuthTestSupport.challengeOf;
import static com.streamvessel.be.mcp.oauth.OAuthTestSupport.query;
import static com.streamvessel.be.mcp.oauth.OAuthTestSupport.signedInSession;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.mcp.audit.AuditLogEntry;
import com.streamvessel.be.mcp.audit.AuditLogRepository;
import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.McpAccessToken;
import com.streamvessel.be.mcp.token.McpAccessTokenRepository;
import com.streamvessel.be.mcp.token.McpAutomationPermission;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenKind;
import com.streamvessel.be.mcp.token.McpTokenService;
import com.streamvessel.be.mcp.token.TokenScopes;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.outbound.GuardedHttps;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.MutableClock;
import com.streamvessel.be.util.Sha256;
import java.lang.reflect.Field;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2RefreshToken;
import org.springframework.security.oauth2.server.authorization.OAuth2Authorization;
import org.springframework.security.oauth2.server.authorization.OAuth2AuthorizationCode;
import org.springframework.security.oauth2.server.authorization.OAuth2TokenType;
import org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationCodeRequestAuthenticationException;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import org.springframework.web.util.UriComponentsBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * The whole connection flow a directory client runs, against Spring's authorization server with
 * the customizations in this package: discovery, open DCR, authorize behind a session, consent,
 * code exchange with PKCE, an MCP request on the access token, rotation, the retry window, reuse
 * detection and revocation. Through the real filter chains, on the unit tier's H2.
 *
 * Several cases are also the guard for a framework override: each fails if its override is
 * removed (see the design note). The unit tier has no /be context path, so the URLs the discovery
 * documents advertise are checked by McpOAuthE2ETest instead.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@DirtiesContext(classMode = DirtiesContext.ClassMode.BEFORE_CLASS)
@Import(McpOAuthFlowTest.Clocks.class)
class McpOAuthFlowTest {

    private static final String CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
    private static final String CLAUDE_CODE_CALLBACK = "http://localhost:53123/callback";
    private static final String CHATGPT_CALLBACK = "https://chatgpt.com/connector_platform_oauth_redirect";
    /** An https callback on no allowlist, which only a user who trusts it can sign in through. */
    private static final String UNLISTED_CALLBACK = "https://my-agent.example/oauth/callback";
    /** app.mcp.public-url in the test properties. */
    private static final String MCP_URL = "https://mcp.streamvessel.test";
    /** The same, with the port MockMvc needs spelled out (see the first dedicated-host case). */
    private static final String MCP_URL_443 = "https://mcp.streamvessel.test:443";

    @TestConfiguration
    static class Clocks {
        @Bean
        @Primary
        MutableClock testClock() {
            // From the real present: the framework checks a token's expiry against Instant.now(), not
            // this clock, so a fixed start would make every expiry here lapse in real time.
            return new MutableClock(Instant.now().truncatedTo(ChronoUnit.SECONDS));
        }

        @Bean
        @Primary
        Documents testDocuments() {
            return new Documents();
        }
    }

    /** Client metadata documents served from a map, standing in for the guarded fetch. */
    static final class Documents implements ClientMetadataDocuments.Fetcher {
        final Map<URI, String> bodies = new ConcurrentHashMap<>();
        /** URLs whose next fetch finds every slot taken, as GuardedHttpsGet would answer. */
        final Set<URI> busyOnce = ConcurrentHashMap.newKeySet();
        /** Run once, mid-fetch, before the body is read: another lookup racing this one. */
        final Map<URI, Runnable> duringFetch = new ConcurrentHashMap<>();

        final AtomicInteger fetches = new AtomicInteger();

        @Override
        public byte[] fetch(URI uri) throws GuardedHttps.Refused {
            fetches.incrementAndGet();
            if (busyOnce.remove(uri)) {
                throw new GuardedHttps.Busy("too many requests in progress");
            }
            Runnable racing = duringFetch.remove(uri);
            if (racing != null) {
                racing.run();
            }
            String body = bodies.get(uri);
            if (body == null) {
                throw new GuardedHttps.Refused("answered 404");
            }
            return body.getBytes(StandardCharsets.UTF_8);
        }

        /** A fresh document URL, so no case shares another's cached row or remembered failure. */
        String publish(String name, String redirectUri) {
            String url = "https://client.example/" + UUID.randomUUID() + "/metadata.json";
            bodies.put(URI.create(url), document(url, name, redirectUri));
            return url;
        }

        static String document(String url, String name, String redirectUri) {
            return "{\"client_id\":\"" + url + "\",\"client_name\":\"" + name + "\",\"redirect_uris\":[\"" + redirectUri
                    + "\"],\"token_endpoint_auth_method\":\"none\"}";
        }
    }

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private UserRepository users;

    @Autowired
    private McpAccessTokenRepository grants;

    @Autowired
    private McpTokenService tokens;

    @Autowired
    private McpOAuthAuthorizationRepository authorizations;

    @Autowired
    private McpOAuthClients clients;

    @Autowired
    private HashingAuthorizationService authorizationService;

    @Autowired
    private McpOAuthSpentRefreshRepository spentRefreshTokens;

    @Autowired
    private MutableClock clock;

    @Autowired
    private S3ConnectionRepository connections;

    @Autowired
    private Documents documents;

    @Autowired
    private McpOAuthClientRepository clientRows;

    @Autowired
    private AuditLogRepository auditRows;

    private final ObjectMapper json = new ObjectMapper();
    private MockMvc mvc;
    private Long userId;
    private MockHttpSession session;

    @BeforeEach
    void setUp() {
        mvc = MockMvcBuilders.webAppContextSetup(context)
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build();
        String email = newUser("oauth-flow");
        userId = users.findFirstByEmailIgnoreCaseOrderByIdAsc(email)
                .orElseThrow()
                .getId();
        session = signedInSession(email);
    }

    @Test
    void discoveryAdvertisesWhatClaudeNeeds() throws Exception {
        JsonNode metadata = json.readTree(mvc.perform(get("/.well-known/oauth-authorization-server"))
                .andReturn()
                .getResponse()
                .getContentAsString());

        assertThat(metadata.path("registration_endpoint").asString()).endsWith("/oauth/register");
        assertThat(metadata.path("authorization_endpoint").asString()).endsWith("/oauth/authorize");
        assertThat(metadata.path("token_endpoint").asString()).endsWith("/oauth/token");
        assertThat(texts(metadata.path("code_challenge_methods_supported"))).containsExactly("S256");
        assertThat(texts(metadata.path("token_endpoint_auth_methods_supported")))
                .containsExactly("none");
        assertThat(texts(metadata.path("scopes_supported"))).contains("mcp:read", "mcp:write", "mcp:full");
        assertThat(texts(metadata.path("grant_types_supported")))
                .containsExactly("authorization_code", "refresh_token");
        assertThat(metadata.path("authorization_response_iss_parameter_supported")
                        .asBoolean())
                .isTrue();
        // With "none" above, what makes Claude use a metadata document instead of DCR.
        assertThat(metadata.path("client_id_metadata_document_supported").asBoolean())
                .isTrue();
        // Guards the allowlist in describeAuthorizationServer: the framework also lists introspection,
        // revocation, a JWK set and token bindings, none of which serves a client of ours.
        assertThat(metadata.propertyNames())
                .containsExactlyInAnyOrder(
                        "issuer",
                        "authorization_endpoint",
                        "token_endpoint",
                        "registration_endpoint",
                        "scopes_supported",
                        "response_types_supported",
                        "grant_types_supported",
                        "token_endpoint_auth_methods_supported",
                        "code_challenge_methods_supported",
                        "authorization_response_iss_parameter_supported",
                        "client_id_metadata_document_supported");
    }

    // ----- client metadata documents -----

    @Test
    void aClientNamedByItsMetadataDocumentConnectsWithoutRegistering() throws Exception {
        String clientId = documents.publish("Claude", CLAUDE_CALLBACK);
        int fetchesBefore = documents.fetches.get();

        Connection connection = connectAs(clientId, CLAUDE_CALLBACK, "mcp:write", 90);
        JsonNode refreshed = refresh(connection.refreshToken, clientId, 200);

        assertThat(connection.scope).isEqualTo("mcp:write");
        assertThat(refreshed.path("access_token").asString()).startsWith("svmcpa_");
        assertThat(onlyGrant().getName()).isEqualTo("Claude");
        // Authorize, consent, code exchange and refresh all read the one cached copy.
        assertThat(documents.fetches.get() - fetchesBefore).isEqualTo(1);
        JsonNode described = json.readTree(mvc.perform(get("/api/mcp/oauth/clients")
                        .param("clientId", clientId)
                        .session(session))
                .andReturn()
                .getResponse()
                .getContentAsString());
        assertThat(described.path("name").asString()).isEqualTo("Claude");
        assertThat(described.path("documentHost").asString()).isEqualTo("client.example");
        assertThat(texts(described.path("redirectHosts"))).containsExactly("claude.ai");
    }

    @Test
    void aStaleDocumentIsFetchedAgainAndAnOutageKeepsTheCopyButARefusalDoesNot() throws Exception {
        String clientId = documents.publish("Claude", CLAUDE_CALLBACK);
        Connection connection = connectAs(clientId, CLAUDE_CALLBACK, "mcp:read", 90);
        int fetchesBefore = documents.fetches.get();

        // A day on, the document's host is down: the copy fetched before keeps the client working,
        // and the failure is remembered rather than retried on every request.
        clock.advance(McpOAuthClients.DOCUMENT_FRESH_FOR.plusMinutes(1));
        documents.bodies.remove(URI.create(clientId));
        String refreshToken = refresh(connection.refreshToken, clientId, 200)
                .path("refresh_token")
                .asString();
        refreshToken =
                refresh(refreshToken, clientId, 200).path("refresh_token").asString();
        assertThat(documents.fetches.get() - fetchesBefore).isEqualTo(1);

        // Back, but now naming a redirect no registration could: the client is refused.
        clock.advance(McpOAuthClients.FAILED_FETCH_REMEMBERED_FOR.plusSeconds(1));
        documents.bodies.put(
                URI.create(clientId), Documents.document(clientId, "Claude", "http://attacker.example/callback"));
        MockHttpServletResponse refused = mvc.perform(post("/oauth/token")
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .param("grant_type", "refresh_token")
                        .param("refresh_token", refreshToken)
                        .param("client_id", clientId))
                .andReturn()
                .getResponse();
        assertThat(refused.getStatus()).isIn(400, 401);
        assertThat(json.readTree(refused.getContentAsString()).path("error").asString())
                .isEqualTo("invalid_client");
        // Dropped, not kept: a later outage must not fall back to the copy it superseded.
        assertThat(clientRows.findByClientId(clientId)).isEmpty();
    }

    @Test
    void aDocumentThatDoesNotNameItsOwnUrlIsAnUnknownClient() throws Exception {
        String clientId = "https://client.example/" + UUID.randomUUID() + "/metadata.json";
        documents.bodies.put(
                URI.create(clientId),
                Documents.document("https://other.example/metadata.json", "Claude", CLAUDE_CALLBACK));

        MockHttpServletResponse response = mvc.perform(
                        authorizeRequest(clientId, CLAUDE_CALLBACK, challengeOf("v".repeat(43)), "mcp:read")
                                .session(session))
                .andReturn()
                .getResponse();

        // An error page, never a redirect: nothing about this client was validated.
        assertThat(response.getStatus()).isEqualTo(400);
        assertThat(response.getHeader(HttpHeaders.LOCATION)).isNull();
        assertThat(clientRows.findByClientId(clientId)).isEmpty();
    }

    @Test
    void aRefusalDeletesTheCopyARacingLookupStoredMeanwhile() throws Exception {
        String clientId = documents.publish("Claude", CLAUDE_CALLBACK);
        URI url = URI.create(clientId);
        // While this lookup's fetch is in flight, another lookup of the same URL fetches the valid
        // document and stores it; then the publisher's document turns invalid, and this fetch reads it.
        documents.duringFetch.put(url, () -> {
            assertThat(clients.findByClientId(clientId)).isNotNull();
            documents.bodies.put(url, Documents.document(clientId, "Claude", "http://attacker.example/callback"));
        });

        assertThat(clients.findByClientId(clientId)).isNull();
        // The refusal was the last word on this URL, so the copy the racing lookup stored is gone too.
        assertThat(clientRows.findByClientId(clientId)).isEmpty();
    }

    @Test
    void aStaleDocumentFetchedAgainIsCachedForAnotherDay() throws Exception {
        String clientId = documents.publish("Claude", CLAUDE_CALLBACK);
        Connection connection = connectAs(clientId, CLAUDE_CALLBACK, "mcp:read", 90);
        documents.bodies.put(URI.create(clientId), Documents.document(clientId, "Claude 2", CLAUDE_CALLBACK));
        clock.advance(McpOAuthClients.DOCUMENT_FRESH_FOR.plusMinutes(1));
        int fetchesBefore = documents.fetches.get();

        String refreshToken = refresh(connection.refreshToken, clientId, 200)
                .path("refresh_token")
                .asString();
        refresh(refreshToken, clientId, 200);

        // Fetched once, then served from the row it updated: without the new fetch time every later
        // lookup would fetch again.
        assertThat(documents.fetches.get() - fetchesBefore).isEqualTo(1);
        assertThat(clients.findByClientId(clientId).getClientName()).isEqualTo("Claude 2");
    }

    @Test
    void aFetchRefusedForWantOfASlotIsNotHeldAgainstTheUrl() throws Exception {
        String clientId = documents.publish("Claude", CLAUDE_CALLBACK);
        documents.busyOnce.add(URI.create(clientId));
        int fetchesBefore = documents.fetches.get();

        assertThat(clients.findByClientId(clientId)).isNull();
        // At once, not a minute later: the refusal was ours, so the URL is not remembered as failing.
        assertThat(clients.findByClientId(clientId)).isNotNull();
        assertThat(documents.fetches.get() - fetchesBefore).isEqualTo(2);
    }

    @Test
    void anOverlongClientIdIsNeitherLookedUpNorRemembered() throws Exception {
        String clientId = "https://client.example/" + "a".repeat(2 * ClientMetadataDocuments.MAX_CLIENT_ID_LENGTH);
        int fetchesBefore = documents.fetches.get();

        assertThat(clients.findByClientId(clientId)).isNull();
        assertThat(clients.findByClientId(clientId)).isNull();
        assertThat(documents.fetches.get()).isEqualTo(fetchesBefore);
        // Only valid client ids become keys, so an anonymous caller cannot park megabytes there.
        assertThat(failedFetchKeys()).noneMatch(key -> key.length() > ClientMetadataDocuments.MAX_CLIENT_ID_LENGTH);
    }

    @SuppressWarnings("unchecked")
    private Set<String> failedFetchKeys() throws Exception {
        Field field = McpOAuthClients.class.getDeclaredField("failedFetches");
        field.setAccessible(true);
        return ((Map<String, ?>) field.get(clients)).keySet();
    }

    @Test
    void theProtectedResourceDocumentNamesThisMcpAndItsAuthorizationServer() throws Exception {
        JsonNode metadata = json.readTree(mvc.perform(get("/.well-known/oauth-protected-resource/mcp"))
                .andReturn()
                .getResponse()
                .getContentAsString());

        // The unit tier has no context path; McpOAuthE2ETest checks the /be form.
        assertThat(metadata.path("resource").asString()).isEqualTo("http://localhost/mcp");
        assertThat(texts(metadata.path("authorization_servers"))).containsExactly("http://localhost");
        assertThat(texts(metadata.path("scopes_supported")))
                .containsExactly("mcp:read", "mcp:write", "mcp:full", "files:history", "files:purge");
        assertThat(texts(metadata.path("bearer_methods_supported"))).containsExactly("header");
        assertThat(metadata.propertyNames())
                .containsExactlyInAnyOrder(
                        "resource", "authorization_servers", "scopes_supported", "bearer_methods_supported");
        // Whatever follows the prefix, the resource is this deployment's /mcp.
        JsonNode bare = json.readTree(mvc.perform(get("/.well-known/oauth-protected-resource"))
                .andReturn()
                .getResponse()
                .getContentAsString());
        assertThat(bare.path("resource").asString()).isEqualTo("http://localhost/mcp");
        JsonNode other = json.readTree(mvc.perform(get("/.well-known/oauth-protected-resource/files"))
                .andReturn()
                .getResponse()
                .getContentAsString());
        assertThat(other.path("resource").asString()).isEqualTo("http://localhost/mcp");
    }

    /** The authorize endpoint's answer builds the redirect as already encoded; registration must too. */
    @Test
    void registrationRefusesARedirectTheAnswerCouldNotBuild() throws Exception {
        MockHttpServletResponse response = mvc.perform(post("/oauth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"redirect_uris\":[\"http://localhost:1234/cb|x\"],"
                                + "\"token_endpoint_auth_method\":\"none\"}"))
                .andReturn()
                .getResponse();

        assertThat(response.getStatus()).isEqualTo(400);
        assertThat(response.getContentAsString()).contains("invalid_redirect_uri");
    }

    /** A request refused before sign-in goes through the same error handler, so it names the issuer too. */
    @Test
    void aRequestRefusedBeforeSignInNamesTheIssuer() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);

        MockHttpServletResponse refused = mvc.perform(
                        authorizeRequest(clientId, CLAUDE_CALLBACK, challengeOf("v".repeat(43)), "files:all"))
                .andReturn()
                .getResponse();

        assertThat(refused.getStatus()).isEqualTo(302);
        URI callback = URI.create(refused.getHeader(HttpHeaders.LOCATION));
        assertThat(callback.toString()).startsWith(CLAUDE_CALLBACK);
        assertThat(query(callback)).containsEntry("error", "invalid_scope").containsEntry("iss", "http://localhost");
    }

    @Test
    void registrationAcceptsChatGptsFixedCallback() throws Exception {
        assertThat(register(CHATGPT_CALLBACK)).isNotBlank();
    }

    @Test
    void vsCodeRegistersAsItDoesAndSignsInOnWhicheverLoopbackPortItGets() throws Exception {
        // VS Code's dynamic registration, verbatim from src/vs/base/common/oauth.ts
        // (fetchDynamicRegistration): two vscode.dev redirects and two loopback ones.
        MockHttpServletResponse registered = mvc.perform(post("/oauth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"client_name": "Visual Studio Code", "client_uri": "https://code.visualstudio.com",
                                 "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"],
                                 "redirect_uris": ["https://insiders.vscode.dev/redirect", "https://vscode.dev/redirect",
                                                   "http://127.0.0.1/", "http://127.0.0.1:33418/"],
                                 "scope": "mcp:read mcp:write mcp:full", "token_endpoint_auth_method": "none",
                                 "application_type": "native"}
                                """))
                .andReturn()
                .getResponse();
        assertThat(registered.getStatus()).as(registered.getContentAsString()).isEqualTo(201);
        String clientId =
                json.readTree(registered.getContentAsString()).path("client_id").asString();

        // When 33418 is taken VS Code falls back to a random port, which RFC 8252 says the server
        // must accept for loopback (https://github.com/microsoft/vscode/issues/278512).
        // consentPage asserts the request reached the consent page.
        consentPage(clientId, "http://127.0.0.1:59656/", "v".repeat(43), "mcp:read mcp:write mcp:full");
        consentPage(clientId, "https://vscode.dev/redirect", "w".repeat(43), "mcp:read");

        // vscode.dev/redirect forwards only to vscode:// or loopback, so every redirect of this
        // client ends on the user's machine and the consent screen warns as it does for loopback.
        JsonNode described = json.readTree(mvc.perform(get("/api/mcp/oauth/clients")
                        .param("clientId", clientId)
                        .session(session))
                .andReturn()
                .getResponse()
                .getContentAsString());
        assertThat(texts(described.path("redirectHosts")))
                .containsExactlyInAnyOrder("insiders.vscode.dev", "vscode.dev", "127.0.0.1");
        assertThat(described.path("loopbackOnly").asBoolean()).isTrue();
    }

    @Test
    void registrationAcceptsCursorsCallbacks() throws Exception {
        // From Cursor's MCP documentation: the web app and Cursor Agents. Its desktop app's
        // http://localhost:8787/callback is loopback, which needs no entry.
        assertThat(register("https://www.cursor.com/agents/mcp/oauth/callback")).isNotBlank();
    }

    @Test
    void dockersCallbackCountsAsEndingOnThisComputer() throws Exception {
        // mcp.docker.com hands the code on to docker-desktop:// (https://github.com/docker/mcp-gateway/issues/347).
        String clientId = register("https://mcp.docker.com/oauth/callback");
        JsonNode described = json.readTree(mvc.perform(get("/api/mcp/oauth/clients")
                        .param("clientId", clientId)
                        .session(session))
                .andReturn()
                .getResponse()
                .getContentAsString());
        assertThat(described.path("loopbackOnly").asBoolean()).isTrue();
    }

    @Test
    void registrationAcceptsTheCatalogScannersCallbacks() throws Exception {
        assertThat(register("https://connect.smithery.ai/oauth/callback")).isNotBlank();
        assertThat(register("https://glama.ai/mcp/inspector/oauth/callback")).isNotBlank();
        assertThat(register("https://glama.ai/api/app/mcp/oauth/callback")).isNotBlank();
    }

    @Test
    void theAuthorizationServerIssuerIsTheOneTheResourceDocumentNames() throws Exception {
        JsonNode metadata = json.readTree(mvc.perform(get("/.well-known/oauth-authorization-server"))
                .andReturn()
                .getResponse()
                .getContentAsString());

        assertThat(metadata.path("issuer").asString()).isEqualTo("http://localhost");
        // Claude adds offline_access to its request when this lists it, and the framework refuses a
        // scope the client is not registered for. Every grant gets a refresh token regardless.
        assertThat(texts(metadata.path("scopes_supported"))).doesNotContain("offline_access");
    }

    @Test
    void anUnauthenticatedMcpRequestPointsAtTheMetadata() throws Exception {
        MockHttpServletResponse anonymous =
                mvc.perform(post("/mcp")).andReturn().getResponse();
        MockHttpServletResponse badToken = mvc.perform(
                        post("/mcp").header(HttpHeaders.AUTHORIZATION, "Bearer svmcpa_not-a-token"))
                .andReturn()
                .getResponse();

        assertThat(anonymous.getStatus()).isEqualTo(401);
        assertThat(anonymous.getHeader(HttpHeaders.WWW_AUTHENTICATE))
                .isEqualTo("Bearer resource_metadata=\"http://localhost/.well-known/oauth-protected-resource/mcp\"");
        assertThat(badToken.getStatus()).isEqualTo(401);
        assertThat(badToken.getHeader(HttpHeaders.WWW_AUTHENTICATE))
                .isEqualTo("Bearer resource_metadata=\"http://localhost/.well-known/oauth-protected-resource/mcp\", "
                        + "error=\"invalid_token\"");
        // Not a bearer at all, so there is no token to call invalid.
        MockHttpServletResponse basic = mvc.perform(
                        post("/mcp").header(HttpHeaders.AUTHORIZATION, "Basic dXNlcjpwYXNz"))
                .andReturn()
                .getResponse();
        assertThat(basic.getStatus()).isEqualTo(401);
        assertThat(basic.getHeader(HttpHeaders.WWW_AUTHENTICATE)).doesNotContain("error=");
    }

    @Test
    void aResourceThatIsNotThisMcpIsRefused() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);
        String challenge = challengeOf("v".repeat(43));

        MockHttpServletResponse ours = mvc.perform(withResource(
                                authorizeRequest(clientId, CLAUDE_CALLBACK, challenge, "mcp:read"),
                                "http://localhost/mcp")
                        .session(session))
                .andReturn()
                .getResponse();
        MockHttpServletResponse foreign = mvc.perform(withResource(
                                authorizeRequest(clientId, CLAUDE_CALLBACK, challenge, "mcp:read"),
                                "https://other.example/mcp")
                        .session(session))
                .andReturn()
                .getResponse();

        assertThat(URI.create(ours.getHeader(HttpHeaders.LOCATION)).getPath()).isEqualTo("/oauth/consent");
        URI refused = URI.create(foreign.getHeader(HttpHeaders.LOCATION));
        assertThat(refused.toString()).startsWith(CLAUDE_CALLBACK);
        assertThat(query(refused)).containsEntry("error", "invalid_target").containsEntry("iss", "http://localhost");
    }

    /**
     * The dedicated host (app.mcp.public-url) is its own resource, whose metadata names the
     * authorization server on the web app's host. The explicit :443 is MockMvc's: without it the
     * request keeps the mock's default port 80, which no ingress would send with https.
     */
    @Test
    void theDedicatedHostIsItsOwnResourceSignedInOnTheWebAppsHost() throws Exception {
        MockHttpServletResponse anonymous =
                mvc.perform(post(MCP_URL_443 + "/mcp")).andReturn().getResponse();
        assertThat(anonymous.getStatus()).isEqualTo(401);
        assertThat(anonymous.getHeader(HttpHeaders.WWW_AUTHENTICATE))
                .isEqualTo("Bearer resource_metadata=\"" + MCP_URL + "/.well-known/oauth-protected-resource\"");

        JsonNode metadata = json.readTree(mvc.perform(get(MCP_URL_443 + "/.well-known/oauth-protected-resource"))
                .andReturn()
                .getResponse()
                .getContentAsString());
        assertThat(metadata.path("resource").asString()).isEqualTo(MCP_URL);
        // app.front-end.base-url plus the context path, which the unit tier does not have.
        assertThat(texts(metadata.path("authorization_servers"))).containsExactly(HTTPS_APP_STREAMVESSEL_TEST);
        assertThat(metadata.propertyNames())
                .containsExactlyInAnyOrder(
                        "resource", "authorization_servers", "scopes_supported", "bearer_methods_supported");
        // Any other host keeps its own /mcp, as before.
        JsonNode elsewhere = json.readTree(mvc.perform(get("/.well-known/oauth-protected-resource/mcp"))
                .andReturn()
                .getResponse()
                .getContentAsString());
        assertThat(elsewhere.path("resource").asString()).isEqualTo("http://localhost/mcp");
    }

    /**
     * The authorize request reaches the web app's host, so the dedicated URL must be accepted there,
     * with or without the slash a client's URL parser adds to a bare origin.
     */
    @Test
    void theAuthorizationServerAcceptsTheDedicatedHostAsTheResource() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);
        String challenge = challengeOf("v".repeat(43));

        for (String resource : List.of(MCP_URL, MCP_URL + "/")) {
            MockHttpServletResponse ours = mvc.perform(
                            withResource(authorizeRequest(clientId, CLAUDE_CALLBACK, challenge, "mcp:read"), resource)
                                    .session(session))
                    .andReturn()
                    .getResponse();
            assertThat(URI.create(ours.getHeader(HttpHeaders.LOCATION)).getPath())
                    .as(resource)
                    .isEqualTo("/oauth/consent");
        }
        MockHttpServletResponse beneath = mvc.perform(withResource(
                                authorizeRequest(clientId, CLAUDE_CALLBACK, challenge, "mcp:read"), MCP_URL + "/files")
                        .session(session))
                .andReturn()
                .getResponse();
        assertThat(query(URI.create(beneath.getHeader(HttpHeaders.LOCATION)))).containsEntry("error", "invalid_target");
    }

    @Test
    void theConsentPageCanSayWhoIsAskingAndWhereApprovalGoes() throws Exception {
        String claude = register(CLAUDE_CALLBACK);
        String claudeCode = register(CLAUDE_CODE_CALLBACK);

        JsonNode hosted = json.readTree(
                mvc.perform(get("/api/mcp/oauth/clients/" + claude).session(session))
                        .andReturn()
                        .getResponse()
                        .getContentAsString());
        JsonNode local = json.readTree(
                mvc.perform(get("/api/mcp/oauth/clients/" + claudeCode).session(session))
                        .andReturn()
                        .getResponse()
                        .getContentAsString());

        assertThat(hosted.path("name").asString()).isEqualTo("Claude");
        assertThat(texts(hosted.path("redirectHosts"))).containsExactly("claude.ai");
        assertThat(hosted.path("loopbackOnly").asBoolean()).isFalse();
        assertThat(texts(local.path("redirectHosts"))).containsExactly("localhost");
        assertThat(local.path("loopbackOnly").asBoolean()).isTrue();
        assertThat(mvc.perform(get("/api/mcp/oauth/clients/no-such-client").session(session))
                        .andReturn()
                        .getResponse()
                        .getStatus())
                .isEqualTo(404);
        assertThat(mvc.perform(get("/api/mcp/oauth/clients/" + claude))
                        .andReturn()
                        .getResponse()
                        .getStatus())
                .isEqualTo(401);
    }

    private MockHttpServletRequestBuilder registerRequest() {
        return post("/oauth/register")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"client_name\":\"Claude\",\"redirect_uris\":[\"" + CLAUDE_CALLBACK + "\"],"
                        + "\"token_endpoint_auth_method\":\"none\"}");
    }

    @Test
    void registrationTrimsWhatNothingCanUseAndKeepsLiveConnections() throws Exception {
        Connection live = connect(CLAUDE_CALLBACK, "mcp:read", 90);
        String abandonedClient = register(CLAUDE_CALLBACK);
        // Reaches the consent page and stops there: an authorization row with no grant.
        mvc.perform(authorizeRequest(abandonedClient, CLAUDE_CALLBACK, challengeOf("v".repeat(43)), "mcp:read")
                        .session(session))
                .andReturn();
        String neverUsed = register(CLAUDE_CALLBACK);
        String abandonedRowId = clients.findByClientId(abandonedClient).getId();
        assertThat(authorizations.findAll())
                .filteredOn(a -> a.getRegisteredClientId().equals(abandonedRowId))
                .hasSize(1);

        clock.advance(Duration.ofHours(25));
        register(CLAUDE_CALLBACK); // registration is when the purge runs

        assertThat(authorizations.findAll())
                .noneMatch(a -> a.getRegisteredClientId().equals(abandonedRowId));
        assertThat(clients.findByClientId(abandonedClient)).isNull();
        assertThat(clients.findByClientId(neverUsed)).isNull();
        // The live connection, and the client it belongs to, are untouched; its access token has
        // lapsed by now, but its refresh token has not.
        assertThat(clients.findByClientId(live.clientId)).isNotNull();
        refresh(live.refreshToken, live.clientId, 200);
    }

    @Test
    void onlyTheBrowsersAuthorizeRequestIsSentToSignIn() throws Exception {
        for (String path : List.of("/oauth/introspect", "/oauth/revoke")) {
            MockHttpServletResponse response = mvc.perform(post(path)
                            .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                            .param("token", "svmcpa_anything"))
                    .andReturn()
                    .getResponse();
            assertThat(response.getStatus()).as(path).isEqualTo(401);
            assertThat(response.getHeader(HttpHeaders.LOCATION)).as(path).isNull();
        }
    }

    /**
     * Two refreshes racing on one token both read the row before either writes. The second to save
     * must lose, or it silently rotates on top of the first and one client is handed a pair that
     * has already been replaced.
     */
    @Test
    void theSecondOfTwoRacingRotationsIsRefused() throws Exception {
        Connection c = connect(CLAUDE_CALLBACK, "mcp:read", 90);
        var first = authorizationService.findByToken(c.refreshToken, OAuth2TokenType.REFRESH_TOKEN);
        var second = authorizationService.findByToken(c.refreshToken, OAuth2TokenType.REFRESH_TOKEN);

        authorizationService.save(OAuth2Authorization.from(first)
                .refreshToken(new OAuth2RefreshToken(
                        "svmcpr_first", clock.instant(), clock.instant().plusSeconds(60)))
                .build());

        assertThatThrownBy(() -> authorizationService.save(OAuth2Authorization.from(second)
                        .refreshToken(new OAuth2RefreshToken(
                                "svmcpr_second",
                                clock.instant(),
                                clock.instant().plusSeconds(60)))
                        .build()))
                .isInstanceOf(OAuth2AuthenticationException.class);
        refresh("svmcpr_first", c.clientId, 200);
    }

    @Test
    void theWholeConnectionWorksAndNothingSecretIsStored() throws Exception {
        Connection c = connect(CLAUDE_CODE_CALLBACK, "mcp:write", 30);

        assertThat(c.accessToken).startsWith("svmcpa_");
        assertThat(c.refreshToken).startsWith("svmcpr_");
        assertThat(c.scope).isEqualTo("mcp:write");

        McpAccessToken grant = onlyGrant();
        assertThat(grant.getKind()).isEqualTo(McpTokenKind.OAUTH);
        assertThat(grant.getTokenHash()).isNull();
        assertThat(grant.getName()).isEqualTo("Claude");
        assertThat(grant.getFilePermissions()).isEqualTo(McpScope.WRITE.filePermissions());
        assertThat(grant.getExpiresAt()).isEqualTo(clock.instant().plus(Duration.ofDays(30)));

        // The access token is a principal on the MCP path, as the grant row.
        assertThat(tokens.verify(c.accessToken)).map(McpAccessToken::getId).contains(grant.getId());
        MockHttpServletResponse mcp = mvc.perform(
                        post("/mcp")
                                .header(HttpHeaders.AUTHORIZATION, "Bearer " + c.accessToken)
                                .header(HttpHeaders.ACCEPT, "application/json, text/event-stream")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(
                                        "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-06-18\",\"capabilities\":{},\"clientInfo\":{\"name\":\"flow-test\",\"version\":\"0\"}}}"))
                .andReturn()
                .getResponse();
        assertThat(mcp.getStatus()).isEqualTo(200);
        // The refresh token is not a bearer.
        assertThat(tokens.verify(c.refreshToken)).isEmpty();

        // No stored column holds a code, token or state the framework handed out, including after a
        // rotation and a retry, which fill the previous and spent columns.
        JsonNode rotated = refresh(c.refreshToken, c.clientId, 200);
        JsonNode retried = refresh(c.refreshToken, c.clientId, 200);
        String everythingStored = dump(authorizations.findAll()) + dump(spentRefreshTokens.findAll());
        assertThat(everythingStored)
                .doesNotContain(c.accessToken, c.refreshToken, c.code)
                .doesNotContain(texts(rotated, "access_token", "refresh_token"))
                .doesNotContain(texts(retried, "access_token", "refresh_token"));
    }

    /**
     * Every refresh token rotated away from stays spent, not only the last: a thief who rotates
     * twice, or retries inside the window and rotates again, must not push the real client's token
     * out of reach. Presenting it then still ends the connection for both.
     */
    @Test
    void aTokenRotatedAwayFromTwiceAgoIsStillReuse() throws Exception {
        Connection c = connect(CLAUDE_CALLBACK, "mcp:read", 90);
        String thiefR2 =
                refresh(c.refreshToken, c.clientId, 200).path("refresh_token").asString();
        clock.advance(Duration.ofMinutes(10));
        JsonNode thief = refresh(thiefR2, c.clientId, 200);

        refresh(c.refreshToken, c.clientId, 400); // the real client's token, two rotations old

        assertThat(onlyGrant().getRevokedAt()).isNotNull();
        refresh(thief.path("refresh_token").asString(), c.clientId, 400);
    }

    @Test
    void retryingInsideTheWindowAgainAfterARotationCannotEraseTheDeliveredToken() throws Exception {
        Connection c = connect(CLAUDE_CALLBACK, "mcp:read", 90);
        String delivered =
                refresh(c.refreshToken, c.clientId, 200).path("refresh_token").asString();

        // The thief holds the spent token: it retries, rotates, and retries again inside the window.
        String r3 =
                refresh(c.refreshToken, c.clientId, 200).path("refresh_token").asString();
        refresh(r3, c.clientId, 200);
        JsonNode thief = refresh(r3, c.clientId, 200);

        refresh(delivered, c.clientId, 400);

        assertThat(onlyGrant().getRevokedAt()).isNotNull();
        refresh(thief.path("refresh_token").asString(), c.clientId, 400);
    }

    /** A spent code and its verifier authenticate a public client; the endpoints refuse it anyway. */
    @Test
    void introspectionAndRevocationAreClosedEvenToAClientWithASpentCode() throws Exception {
        Connection c = connect(CLAUDE_CALLBACK, "mcp:read", 90);

        for (String path : List.of("/oauth/introspect", "/oauth/revoke")) {
            MockHttpServletResponse response = mvc.perform(post(path)
                            .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                            .param("token", c.accessToken)
                            .param("client_id", c.clientId)
                            .param("code", c.code)
                            .param("code_verifier", c.verifier))
                    .andReturn()
                    .getResponse();
            assertThat(response.getStatus()).as(path).isIn(401, 403);
        }
        assertThat(tokens.verify(c.accessToken)).isPresent();
    }

    /** The client's own state is echoed back, so it may be as long as the client likes. */
    @Test
    void aLongClientStateIsAccepted() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);
        String state = "s".repeat(4000);

        MockHttpServletResponse response = mvc.perform(withState(
                                authorizeRequest(clientId, CLAUDE_CALLBACK, challengeOf("w".repeat(43)), "mcp:read"),
                                state)
                        .session(session))
                .andReturn()
                .getResponse();

        assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(302);
        assertThat(URI.create(response.getHeader(HttpHeaders.LOCATION)).getPath())
                .isEqualTo("/oauth/consent");
    }

    @Test
    void refreshRotatesKeepsTheOldAccessTokenAndForgivesOneRetry() throws Exception {
        Connection c = connect(CLAUDE_CALLBACK, "mcp:read", 90);

        JsonNode first = refresh(c.refreshToken, c.clientId, 200);
        String a2 = first.path("access_token").asString();
        String r2 = first.path("refresh_token").asString();
        assertThat(r2).startsWith("svmcpr_").isNotEqualTo(c.refreshToken);
        // Claude refreshes early: calls still in flight on the old access token keep working.
        assertThat(tokens.verify(c.accessToken)).isPresent();
        assertThat(tokens.verify(a2)).isPresent();

        // The response to that refresh was lost; the client retries with the token it still holds.
        clock.advance(Duration.ofSeconds(30));
        JsonNode retry = refresh(c.refreshToken, c.clientId, 200);
        String r3 = retry.path("refresh_token").asString();
        assertThat(r3).isNotEqualTo(r2).isNotEqualTo(c.refreshToken);
        // The access token the client still holds keeps working; the one it never received does not.
        assertThat(tokens.verify(c.accessToken)).isPresent();
        assertThat(tokens.verify(a2)).isEmpty();
        assertThat(tokens.verify(retry.path("access_token").asString())).isPresent();

        // A second use of the original token is reuse: the whole grant ends.
        refresh(c.refreshToken, c.clientId, 400);
        assertThat(onlyGrant().getRevokedAt()).isNotNull();
        assertThat(tokens.verify(retry.path("access_token").asString())).isEmpty();
        refresh(r3, c.clientId, 400);
    }

    @Test
    void aRetryOutsideTheWindowIsReuse() throws Exception {
        Connection c = connect(CLAUDE_CALLBACK, "mcp:read", 90);
        JsonNode first = refresh(c.refreshToken, c.clientId, 200);

        clock.advance(HashingAuthorizationService.REFRESH_RETRY_GRACE.plusSeconds(1));
        refresh(c.refreshToken, c.clientId, 400);

        assertThat(onlyGrant().getRevokedAt()).isNotNull();
        refresh(first.path("refresh_token").asString(), c.clientId, 400);
    }

    @Test
    void revokingTheGrantEndsAccessAndRefreshAtOnce() throws Exception {
        Connection c = connect(CLAUDE_CALLBACK, "mcp:full", 90);

        UUID grantId = onlyGrant().getId();
        assertThat(tokens.revoke(userId, grantId)).isTrue();

        assertThat(tokens.verify(c.accessToken)).isEmpty();
        refresh(c.refreshToken, c.clientId, 400);
        // Nothing can use them any more, so they go with the grant rather than waiting for a purge.
        assertThat(authorizations.findAll()).noneMatch(a -> grantId.equals(a.getGrantId()));
    }

    /**
     * Every value the framework looks up came from a request, so it is hashed whatever it looks
     * like. A lookup that honoured the placeholder form would make each stored hash a credential.
     */
    @Test
    void aStoredHashIsNotACredential() throws Exception {
        Connection c = connect(CLAUDE_CALLBACK, "mcp:read", 90);

        refresh(HashingAuthorizationService.PLACEHOLDER + Sha256.hex(c.refreshToken), c.clientId, 400);

        // Not taken for reuse either: the grant is untouched and the real token still refreshes.
        assertThat(onlyGrant().getRevokedAt()).isNull();
        refresh(c.refreshToken, c.clientId, 200);
    }

    @Test
    void aClientAskingForAShorthandCanBeGrantedLess() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);
        String verifier = "w".repeat(43);

        URI consentPage = consentPage(clientId, CLAUDE_CALLBACK, verifier, "mcp:write");
        assertThat(query(consentPage).get("scope").split(" "))
                .containsExactlyInAnyOrder("mcp:read", "mcp:write", "files:list", "files:read", "files:write");
        String code = approve(clientId, query(consentPage).get("state"), "mcp:read", 90, CLAUDE_CALLBACK);
        JsonNode granted = exchange(clientId, code, CLAUDE_CALLBACK, verifier, 200);

        assertThat(granted.path("scope").asString()).isEqualTo("mcp:read");
        assertThat(onlyGrant().getFilePermissions()).isEqualTo(McpScope.READ.filePermissions());
    }

    /** The case the file permissions exist for: an app that may only upload. */
    @Test
    void aClientAskingToWriteOnlyIsOfferedNothingElseAndGetsAWriteOnlyGrant() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);
        String verifier = "w".repeat(43);

        URI consentPage = consentPage(clientId, CLAUDE_CALLBACK, verifier, "files:write");
        // No shorthand fits inside Write alone, so none is offered.
        assertThat(query(consentPage).get("scope").split(" ")).containsExactly("files:write");
        String code = approve(clientId, query(consentPage).get("state"), "files:write", 90, CLAUDE_CALLBACK);
        JsonNode granted = exchange(clientId, code, CLAUDE_CALLBACK, verifier, 200);

        assertThat(granted.path("scope").asString()).isEqualTo("files:write");
        McpAccessToken grant = onlyGrant();
        assertThat(grant.getFilePermissions()).isEqualTo(FilePermissions.of(FilePermission.WRITE));
        assertThat(grant.getFilePermissions().nearestTier()).isNull();
    }

    /** The consent page posts the permissions the user kept, one scope each; the grant holds them together. */
    @Test
    void theUserNarrowsAShorthandToSomeOfItsPermissions() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);
        String verifier = "w".repeat(43);

        URI consentPage = consentPage(clientId, CLAUDE_CALLBACK, verifier, "mcp:full");
        String code = approve(clientId, query(consentPage).get("state"), "files:list files:write", 90, CLAUDE_CALLBACK);
        exchange(clientId, code, CLAUDE_CALLBACK, verifier, 200);

        assertThat(onlyGrant().getFilePermissions())
                .isEqualTo(FilePermissions.of(FilePermission.LIST, FilePermission.WRITE));
    }

    /** A request is a ceiling: the consent cannot grant a permission the client did not ask for. */
    @Test
    void theConsentCannotWidenWhatTheClientAskedFor() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);
        String verifier = "w".repeat(43);
        URI consentPage = consentPage(clientId, CLAUDE_CALLBACK, verifier, "files:write");

        MockHttpServletResponse back = mvc.perform(post("/oauth/authorize")
                        .session(session)
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .param("client_id", clientId)
                        .param("state", query(consentPage).get("state"))
                        .param("scope", "files:write", "files:delete"))
                .andReturn()
                .getResponse();

        URI callback = URI.create(back.getHeader(HttpHeaders.LOCATION));
        assertThat(query(callback).get("error")).isEqualTo("invalid_scope");
        assertThat(grants.findAllByUserIdOrderByCreatedAtDesc(userId)).isEmpty();
    }

    @Test
    void aConsentWithoutPlacesReachesTheWholeAccount() throws Exception {
        connect(CLAUDE_CALLBACK, "mcp:read", 90);

        assertThat(tokens.scopesOf(onlyGrant()).isUnrestricted()).isTrue();
    }

    @Test
    void theConsentsPlacesBecomeTheGrantsScopesWhenTheCodeIsExchanged() throws Exception {
        UUID own = connectionOf(userId);
        String clientId = register(CLAUDE_CALLBACK);
        String verifier = "w".repeat(43);
        URI consentPage = consentPage(clientId, CLAUDE_CALLBACK, verifier, "mcp:read");
        String places = "[{\"connectionId\":\"" + own + "\",\"bucket\":\"media\",\"keyPrefix\":\" /team\"},"
                + "{\"connectionId\":\"" + own + "\",\"bucket\":\"logs\"}]";

        MockHttpServletResponse back = consent(clientId, query(consentPage).get("state"), places);
        String code = query(URI.create(back.getHeader(HttpHeaders.LOCATION))).get("code");
        // Nothing is written against a grant until the code is exchanged: there is none yet.
        assertThat(grants.findAllByUserIdOrderByCreatedAtDesc(userId)).isEmpty();
        exchange(clientId, code, CLAUDE_CALLBACK, verifier, 200);

        // The grant's rows hold the places from here on.
        assertThat(authorizations.findAll())
                .allSatisfy(row -> assertThat(row.getConsentConnectionScopes()).isNull());
        TokenScopes scopes = tokens.scopesOf(onlyGrant());
        assertThat(scopes.byConnection().keySet()).containsExactly(own);
        // Stored as a token's would be: the prefix normalised to the folder it names.
        assertThat(scopes.grantFor(own).scopes())
                .extracting(ShareScope::bucket, ShareScope::keyPrefix)
                .containsExactlyInAnyOrder(tuple("media", "team/"), tuple("logs", ""));
    }

    @Test
    void aPlaceOnAConnectionTheUserDoesNotReachGoesBackToTheClientAsInvalidRequest() throws Exception {
        UUID strangers = connectionOf(userId + 1_000_000);

        assertConsentRefused("[{\"connectionId\":\"" + strangers + "\"}]");
    }

    @Test
    void placesThatAreNotAJsonArrayGoBackToTheClientAsInvalidRequest() throws Exception {
        assertConsentRefused("{\"connectionId\":");
        // Only an absent field or [] is the whole account.
        assertConsentRefused("null");
    }

    /** As the token API reads them: Spring's mapper ignores a field it does not know. */
    @Test
    void aPlaceCarryingAnUnknownFieldIsAccepted() throws Exception {
        UUID own = connectionOf(userId);
        String clientId = register(CLAUDE_CALLBACK);
        URI consentPage = consentPage(clientId, CLAUDE_CALLBACK, "w".repeat(43), "mcp:read");

        MockHttpServletResponse back = consent(
                clientId, query(consentPage).get("state"), "[{\"connectionId\":\"" + own + "\",\"label\":\"x\"}]");

        assertThat(query(URI.create(back.getHeader(HttpHeaders.LOCATION)))).containsKey("code");
    }

    @Test
    void aPlaceTheTokenPageWouldRefuseIsRefusedHereToo() throws Exception {
        UUID own = connectionOf(userId);

        // A folder without a bucket would name that folder in every bucket at once.
        assertConsentRefused("[{\"connectionId\":\"" + own + "\",\"keyPrefix\":\"team\"}]");
    }

    @Test
    void aConsentWithoutTheAutomationsLineGrantsNoAutomationsPermission() throws Exception {
        connect(CLAUDE_CALLBACK, "mcp:write", 90);

        assertThat(onlyGrant().getAutomations()).isEqualTo(McpAutomationPermission.NONE);
    }

    /** The n8n node's sign-in: READ on files and MANAGE on automations, neither implying the other. */
    @Test
    void theAutomationsPermissionChosenOnTheConsentScreenIsTheGrantsWhenTheCodeIsExchanged() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);
        String verifier = "w".repeat(43);
        URI consentPage = consentPage(clientId, CLAUDE_CALLBACK, verifier, "mcp:read");

        MockHttpServletResponse back = consentWith(clientId, query(consentPage).get("state"), "automations", "manage");
        exchange(
                clientId,
                query(URI.create(back.getHeader(HttpHeaders.LOCATION))).get("code"),
                CLAUDE_CALLBACK,
                verifier,
                200);

        McpAccessToken grant = onlyGrant();
        assertThat(grant.getAutomations()).isEqualTo(McpAutomationPermission.MANAGE);
        assertThat(grant.getFilePermissions()).isEqualTo(McpScope.READ.filePermissions());
    }

    @Test
    void anAutomationsChoiceTheScreenDoesNotOfferGoesBackToTheClientAsInvalidRequest() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);
        URI consentPage = consentPage(clientId, CLAUDE_CALLBACK, "w".repeat(43), "mcp:read");

        MockHttpServletResponse back = consentWith(clientId, query(consentPage).get("state"), "automations", "admin");

        Map<String, String> callback = query(URI.create(back.getHeader(HttpHeaders.LOCATION)));
        assertThat(callback).containsEntry("error", "invalid_request").doesNotContainKey("code");
        assertThat(callback.get("error_description")).startsWith("automations: ");
        assertThat(grants.findAllByUserIdOrderByCreatedAtDesc(userId)).isEmpty();
    }

    private MockHttpServletResponse consentWith(String clientId, String internalState, String name, String value)
            throws Exception {
        MockHttpServletResponse back = mvc.perform(post("/oauth/authorize")
                        .session(session)
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .param("client_id", clientId)
                        .param("state", internalState)
                        .param("scope", "mcp:read")
                        .param("expires_in_days", "90")
                        .param(name, value))
                .andReturn()
                .getResponse();
        assertThat(back.getStatus()).as(back.getContentAsString()).isEqualTo(302);
        return back;
    }

    private void assertConsentRefused(String places) throws Exception {
        String clientId = register(CLAUDE_CALLBACK);
        URI consentPage = consentPage(clientId, CLAUDE_CALLBACK, "w".repeat(43), "mcp:read");

        MockHttpServletResponse back = consent(clientId, query(consentPage).get("state"), places);

        Map<String, String> callback = query(URI.create(back.getHeader(HttpHeaders.LOCATION)));
        assertThat(back.getHeader(HttpHeaders.LOCATION)).startsWith(CLAUDE_CALLBACK);
        assertThat(callback)
                .containsEntry("error", "invalid_request")
                .containsEntry("state", "client-state")
                .containsEntry("iss", "http://localhost")
                .doesNotContainKey("code");
        assertThat(callback.get("error_description")).startsWith("connection_scopes: ");
        assertThat(grants.findAllByUserIdOrderByCreatedAtDesc(userId)).isEmpty();

        // Going Back and approving again cannot revive a flow the client was told failed.
        MockHttpServletResponse again = mvc.perform(post("/oauth/authorize")
                        .session(session)
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .param("client_id", clientId)
                        .param("state", query(consentPage).get("state"))
                        .param("scope", "mcp:read")
                        .param("expires_in_days", "90"))
                .andReturn()
                .getResponse();
        assertThat(again.getStatus()).isEqualTo(400);
        assertThat(again.getHeader(HttpHeaders.LOCATION)).isNull();
    }

    private MockHttpServletResponse consent(String clientId, String internalState, String places) throws Exception {
        MockHttpServletResponse back = mvc.perform(post("/oauth/authorize")
                        .session(session)
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .param("client_id", clientId)
                        .param("state", internalState)
                        .param("scope", "mcp:read")
                        .param("expires_in_days", "90")
                        .param("connection_scopes", places))
                .andReturn()
                .getResponse();
        assertThat(back.getStatus()).as(back.getContentAsString()).isEqualTo(302);
        return back;
    }

    private UUID connectionOf(Long owner) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setUserId(owner);
        connection.setAccessKey("access-key");
        connection.setSecretKey("encrypted-secret");
        connection.setServiceEndpoint("https://s3.example.com");
        return connections.save(connection).getId();
    }

    @Test
    void aClientAskingForNoScopeIsOfferedEveryPermissionAndShorthand() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);

        URI consentPage = consentPage(clientId, CLAUDE_CALLBACK, "w".repeat(43), null);

        assertThat(query(consentPage).get("scope").split(" "))
                .containsExactlyInAnyOrder(
                        "mcp:read", "mcp:write", "mcp:full", "files:list", "files:read", "files:write", "files:delete");
    }

    /** mcp:full is today's four permissions: history is offered only to a client that names it. */
    @Test
    void mcpFullOffersNoHistory() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);

        URI consentPage = consentPage(clientId, CLAUDE_CALLBACK, "h".repeat(43), "mcp:full");

        assertThat(query(consentPage).get("scope").split(" ")).doesNotContain("files:history", "files:purge");
    }

    @Test
    void aClientNamingTheHistoryScopesIsOfferedThemAndKeepsOnlyWhatTheUserTicks() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);
        String verifier = "p".repeat(43);

        URI consentPage = consentPage(
                clientId, CLAUDE_CALLBACK, verifier, "mcp:read mcp:write mcp:full files:history files:purge");
        assertThat(query(consentPage).get("scope").split(" ")).contains("files:history", "files:purge");
        String code = approve(
                clientId, query(consentPage).get("state"), "files:list files:read files:history", 30, CLAUDE_CALLBACK);
        exchange(clientId, code, CLAUDE_CALLBACK, verifier, 200);

        assertThat(onlyGrant().getFilePermissions())
                .isEqualTo(FilePermissions.of(FilePermission.LIST, FilePermission.OPEN, FilePermission.HISTORY));
    }

    @Test
    void aCodeIsSpentByItsExchangeAndItsReuseKillsWhatItIssued() throws Exception {
        Connection c = connect(CLAUDE_CALLBACK, "mcp:read", 90);

        exchange(c.clientId, c.code, CLAUDE_CALLBACK, c.verifier, 400);

        assertThat(tokens.verify(c.accessToken)).isEmpty();
        refresh(c.refreshToken, c.clientId, 400);
    }

    /**
     * The retry window forgives a lost response, so a thief holding the spent token could pose as a
     * retry and take the connection over. The token the retry replaced is remembered: when its real
     * holder presents it, that is reuse, and the grant ends for both.
     */
    @Test
    void theRefreshTokenARetryReplacedIsReuse() throws Exception {
        Connection c = connect(CLAUDE_CALLBACK, "mcp:read", 90);
        String delivered =
                refresh(c.refreshToken, c.clientId, 200).path("refresh_token").asString();

        JsonNode stolen = refresh(c.refreshToken, c.clientId, 200); // inside the window: looks like a retry
        refresh(delivered, c.clientId, 400);

        assertThat(onlyGrant().getRevokedAt()).isNotNull();
        refresh(stolen.path("refresh_token").asString(), c.clientId, 400);
        assertThat(tokens.verify(stolen.path("access_token").asString())).isEmpty();
    }

    @Test
    void aDenialGoesBackToTheClientAsAccessDenied() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);
        URI consentPage = consentPage(clientId, CLAUDE_CALLBACK, "w".repeat(43), "mcp:read");

        // The consent page denies by submitting no scope.
        MockHttpServletResponse denied = mvc.perform(post("/oauth/authorize")
                        .session(session)
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .param("client_id", clientId)
                        .param("state", query(consentPage).get("state"))
                        .param("expires_in_days", "90"))
                .andReturn()
                .getResponse();

        assertThat(denied.getStatus()).isEqualTo(302);
        URI callback = URI.create(denied.getHeader(HttpHeaders.LOCATION));
        assertThat(callback.toString()).startsWith(CLAUDE_CALLBACK);
        assertThat(query(callback))
                .containsEntry("error", "access_denied")
                .containsEntry("state", "client-state")
                .containsEntry("iss", "http://localhost");
        assertThat(grants.findAllByUserIdOrderByCreatedAtDesc(userId)).isEmpty();
    }

    /** Guards NeverRememberedConsent: without it the second request skips consent and no grant is made. */
    @Test
    void aClientApprovedBeforeIsShownTheConsentScreenAgain() throws Exception {
        Connection c = connect(CLAUDE_CALLBACK, "mcp:read", 90);

        MockHttpServletResponse again = mvc.perform(
                        authorizeRequest(c.clientId, CLAUDE_CALLBACK, challengeOf("w".repeat(43)), "mcp:read")
                                .session(session))
                .andReturn()
                .getResponse();

        assertThat(URI.create(again.getHeader(HttpHeaders.LOCATION)).getPath()).isEqualTo("/oauth/consent");
    }

    @Test
    void introspectionAndRevocationDoNotAuthenticateAPublicClient() throws Exception {
        Connection c = connect(CLAUDE_CALLBACK, "mcp:read", 90);

        for (String path : List.of("/oauth/introspect", "/oauth/revoke")) {
            MockHttpServletResponse response = mvc.perform(post(path)
                            .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                            .param("token", c.accessToken)
                            .param("grant_type", "refresh_token")
                            .param("client_id", c.clientId))
                    .andReturn()
                    .getResponse();
            assertThat(response.getStatus()).as(path).isEqualTo(401);
        }
        assertThat(tokens.verify(c.accessToken)).isPresent();
    }

    /**
     * An access token is authorized by its grant's tier, so a refresh cannot claim to narrow it. The
     * consent page submits one scope; a consent naming two is the only way to have a lower one to
     * narrow to.
     */
    @Test
    void aRefreshAskingForLessIsToldWhatItGets() throws Exception {
        Connection c = connect(CLAUDE_CALLBACK, "mcp:read mcp:write", 90);

        MockHttpServletResponse response = mvc.perform(post("/oauth/token")
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .param("grant_type", "refresh_token")
                        .param("refresh_token", c.refreshToken)
                        .param("client_id", c.clientId)
                        .param("scope", "mcp:read"))
                .andReturn()
                .getResponse();

        assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(200);
        assertThat(onlyGrant().getFilePermissions()).isEqualTo(McpScope.WRITE.filePermissions());
        assertThat(json.readTree(response.getContentAsString())
                        .path("scope")
                        .asString()
                        .split(" "))
                .containsExactlyInAnyOrder("mcp:read", "mcp:write");
    }

    /** A refresh read before its grant was revoked must not write the deleted row back. */
    @Test
    void aRefreshThatRacesARevocationIsRefused() throws Exception {
        Connection c = connect(CLAUDE_CALLBACK, "mcp:read", 90);
        var inFlight = authorizationService.findByToken(c.refreshToken, OAuth2TokenType.REFRESH_TOKEN);
        UUID grantId = onlyGrant().getId();

        tokens.revoke(userId, grantId);

        assertThatThrownBy(() -> authorizationService.save(OAuth2Authorization.from(inFlight)
                        .refreshToken(new OAuth2RefreshToken(
                                "svmcpr_late", clock.instant(), clock.instant().plusSeconds(60)))
                        .build()))
                .isInstanceOf(OAuth2AuthenticationException.class);
        assertThat(authorizations.findById(inFlight.getId())).isEmpty();
    }

    /**
     * Once a code exists, a save from a stale read is refused, and in the one exception type the
     * authorize endpoint can answer as well as the token endpoint (it casts to it).
     */
    @Test
    void aStaleSaveAfterTheCodeIsIssuedIsRefused() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);
        String code = authorizeAndConsent(clientId, CLAUDE_CALLBACK, "w".repeat(43), "mcp:read", 90);
        OAuth2TokenType codeType = new OAuth2TokenType("code");
        var first = authorizationService.findByToken(code, codeType);
        var second = authorizationService.findByToken(code, codeType);

        authorizationService.save(OAuth2Authorization.from(first)
                .invalidate(first.getToken(OAuth2AuthorizationCode.class).getToken())
                .build());

        assertThatThrownBy(() -> authorizationService.save(OAuth2Authorization.from(second)
                        .invalidate(
                                second.getToken(OAuth2AuthorizationCode.class).getToken())
                        .build()))
                .isInstanceOf(OAuth2AuthorizationCodeRequestAuthenticationException.class);
    }

    @Test
    void wrongVerifierDoesNotSpendTheCode() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);
        String verifier = Base64Url.encode(new byte[32]) + "x";
        String code = authorizeAndConsent(clientId, CLAUDE_CALLBACK, verifier, "mcp:read", 90);

        exchange(clientId, code, CLAUDE_CALLBACK, verifier + "wrong", 400);

        // Recorded, not asserted as desired: the framework compares the verifier before it claims
        // the code, so the right verifier still works afterwards. ClientAuthCodeService does the
        // opposite (claim first) and this design note asks for that.
        exchange(clientId, code, CLAUDE_CALLBACK, verifier, 200);
    }

    @Test
    void registrationRefusesARedirectThatIsNeitherHttpsNorLoopback() throws Exception {
        for (String uri :
                List.of("http://evil.example/cb", "cursor://anysphere.cursor-mcp/oauth/callback", "https:///cb")) {
            MockHttpServletResponse response = mvc.perform(post("/oauth/register")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"client_name\":\"Claude\",\"redirect_uris\":[\"" + uri + "\"],"
                                    + "\"token_endpoint_auth_method\":\"none\"}"))
                    .andReturn()
                    .getResponse();

            assertThat(response.getStatus()).as(uri).isEqualTo(400);
            assertThat(response.getContentAsString()).as(uri).contains("invalid_redirect_uri");
        }
    }

    /** Registration is open to any https callback; where a code may go is decided at authorize. */
    @Test
    void registrationAcceptsAnyHttpsRedirect() throws Exception {
        assertThat(register(UNLISTED_CALLBACK)).isNotBlank();
    }

    @Test
    void registrationAcceptsAScopeClaudeMightSend() throws Exception {
        MockHttpServletResponse response = mvc.perform(post("/oauth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"client_name\":\"Claude\",\"redirect_uris\":[\"" + CLAUDE_CALLBACK + "\"],"
                                + "\"token_endpoint_auth_method\":\"none\",\"scope\":\"mcp:read offline_access\"}"))
                .andReturn()
                .getResponse();

        assertThat(response.getStatus()).isEqualTo(201);
    }

    @Test
    void anUnregisteredRedirectIsAnErrorPageNotARedirect() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);

        MockHttpServletResponse response = mvc.perform(
                        authorizeRequest(clientId, "https://evil.example/cb", challengeOf("v".repeat(43)), "mcp:read")
                                .session(session))
                .andReturn()
                .getResponse();

        assertThat(response.getStatus()).isEqualTo(400);
        assertThat(response.getHeader(HttpHeaders.LOCATION)).isNull();
    }

    @Test
    void authorizeWithoutASessionGoesToSignInAndComesBack() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);
        MockHttpServletRequestBuilder request =
                authorizeRequest(clientId, CLAUDE_CALLBACK, challengeOf("v".repeat(43)), "mcp:read");

        MockHttpServletResponse response = mvc.perform(request).andReturn().getResponse();

        assertThat(response.getStatus()).isEqualTo(302);
        // Server-relative: the browser stays on whichever of the two hosts it arrived on.
        String signIn = response.getHeader(HttpHeaders.LOCATION);
        assertThat(signIn).startsWith("/mcp/connect?continue=");
        String back = query(URI.create(signIn)).get("continue");
        assertThat(back).startsWith("/oauth/authorize?response_type=code&client_id=" + clientId);
        // Following it with a session lands on the consent page, as the first request would have.
        MockHttpServletResponse resumed =
                mvc.perform(get(URI.create(back)).session(session)).andReturn().getResponse();
        assertThat(URI.create(resumed.getHeader(HttpHeaders.LOCATION)).getPath())
                .isEqualTo("/oauth/consent");
    }

    @Test
    void theConsentBounceHandsTheQueryToTheWebAppOnTheSameHost() throws Exception {
        String clientId = register(CLAUDE_CALLBACK);

        URI consentPage = consentPage(clientId, CLAUDE_CALLBACK, "w".repeat(43), "mcp:read");

        assertThat(consentPage.getHost()).isNull();
        assertThat(consentPage.getPath()).isEqualTo("/mcp/connect");
        assertThat(query(consentPage)).containsOnlyKeys("scope", "client_id", "state");
        assertThat(query(consentPage).get("client_id")).isEqualTo(clientId);
    }

    /**
     * The framework's converter copies requested scopes into the client, which is why its DCR scope
     * check exists. Ours overwrites them; this is the test that makes dropping the check safe.
     */
    @Test
    void registrationNeverGrantsTheScopesItAsksFor() throws Exception {
        MockHttpServletResponse response = mvc.perform(post("/oauth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"client_name\":\"Claude\",\"redirect_uris\":[\"" + CLAUDE_CALLBACK + "\"],"
                                + "\"token_endpoint_auth_method\":\"client_secret_basic\","
                                + "\"scope\":\"admin mcp:full openid\"}"))
                .andReturn()
                .getResponse();

        assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(201);
        JsonNode registered = json.readTree(response.getContentAsString());
        assertThat(registered.path("scope").asString().split(" "))
                .containsExactlyInAnyOrder(
                        "mcp:read",
                        "mcp:write",
                        "mcp:full",
                        "files:list",
                        "files:read",
                        "files:write",
                        "files:delete",
                        "files:history",
                        "files:purge");
        assertThat(registered.path("token_endpoint_auth_method").asString()).isEqualTo("none");
        assertThat(registered.has("client_secret")).isFalse();
        var stored = clients.findByClientId(registered.path("client_id").asString());
        assertThat(stored.getScopes())
                .containsExactlyInAnyOrder(
                        "mcp:read",
                        "mcp:write",
                        "mcp:full",
                        "files:list",
                        "files:read",
                        "files:write",
                        "files:delete",
                        "files:history",
                        "files:purge");
    }

    @Test
    void aClientNameIsShownPlainAndShort() throws Exception {
        MockHttpServletResponse response = mvc.perform(post("/oauth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"client_name\":\"  Cla\\u0007ude " + "x".repeat(200) + "\",\"redirect_uris\":[\""
                                + CLAUDE_CALLBACK + "\"],\"token_endpoint_auth_method\":\"none\"}"))
                .andReturn()
                .getResponse();

        String name =
                json.readTree(response.getContentAsString()).path("client_name").asString();
        assertThat(name).startsWith("Claude x").hasSize(McpOAuthClients.MAX_NAME_LENGTH);
    }

    @Test
    void registrationRefusesTooManyRedirects() throws Exception {
        String six = String.join(",", Collections.nCopies(6, "\"" + CLAUDE_CALLBACK + "\""));
        MockHttpServletResponse response = mvc.perform(post("/oauth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"client_name\":\"Claude\",\"redirect_uris\":[" + six
                                + "],\"token_endpoint_auth_method\":\"none\"}"))
                .andReturn()
                .getResponse();

        assertThat(response.getStatus()).isEqualTo(400);
    }

    // ----- trusted redirect URIs -----

    @Test
    void anUntrustedRedirectGoesToTheExplainerNeverToTheClient() throws Exception {
        String clientId = register(UNLISTED_CALLBACK);

        assertUntrustedPage(authorizeUnlisted(clientId, "mcp:read", session), UNLISTED_CALLBACK);
    }

    /** The page can add the URI and repeat the refused request, which then reaches consent. */
    @Test
    void theRefusedRequestCanBeRepeatedOnceTheUserTrustsTheUri() throws Exception {
        String clientId = register(UNLISTED_CALLBACK);
        MockHttpServletResponse refused = authorizeUnlisted(clientId, "mcp:read", session);
        String retry =
                query(URI.create(refused.getHeader(HttpHeaders.LOCATION))).get("retry");
        assertThat(retry).startsWith("/oauth/authorize?response_type=code&client_id=" + clientId);

        trust(session, UNLISTED_CALLBACK, 200);
        MockHttpServletResponse repeated =
                mvc.perform(get(URI.create(retry)).session(session)).andReturn().getResponse();

        assertThat(repeated.getStatus()).isEqualTo(302);
        assertThat(URI.create(repeated.getHeader(HttpHeaders.LOCATION)).getPath())
                .isEqualTo("/oauth/consent");
    }

    /**
     * Before sign-in nobody trusts the URI, so the framework's own errors, which it would send to
     * the client, go through sign-in first: an authorize link is never a redirect off this host.
     */
    @Test
    void signedOutAnUntrustedRedirectReachesSignInAndNoErrorReachesTheClient() throws Exception {
        String clientId = register(UNLISTED_CALLBACK);

        for (String scope : List.of("mcp:read", "admin")) {
            MockHttpServletResponse response = authorizeUnlisted(clientId, scope, null);
            assertThat(response.getStatus()).as(scope).isEqualTo(302);
            assertThat(response.getHeader(HttpHeaders.LOCATION)).as(scope).startsWith("/mcp/connect?continue=");
        }
    }

    /** Signed in, the same error reaches a client the user trusts, rather than reading as untrusted. */
    @Test
    void aSignedOutErrorReachesATrustedClientOnceTheUserSignsIn() throws Exception {
        trust(session, UNLISTED_CALLBACK, 200);
        String clientId = register(UNLISTED_CALLBACK);
        String signIn = authorizeUnlisted(clientId, "admin", null).getHeader(HttpHeaders.LOCATION);

        MockHttpServletResponse back = mvc.perform(
                        get(URI.create(query(URI.create(signIn)).get("continue")))
                                .session(session))
                .andReturn()
                .getResponse();

        URI callback = URI.create(back.getHeader(HttpHeaders.LOCATION));
        assertThat(callback.toString()).startsWith(UNLISTED_CALLBACK);
        assertThat(query(callback).get("error")).isEqualTo("invalid_scope");
    }

    /** A trusted URI is offered every tier, as one on the allowlist is; the user picks. */
    @Test
    void aTrustedRedirectCanConnectAtAnyTier() throws Exception {
        trust(session, UNLISTED_CALLBACK, 200);
        String clientId = register(UNLISTED_CALLBACK);
        String verifier = "t".repeat(43);

        URI consentPage = consentPage(clientId, UNLISTED_CALLBACK, verifier, "mcp:read mcp:write mcp:full");
        assertThat(query(consentPage).get("scope").split(" "))
                .containsExactlyInAnyOrder(
                        "mcp:read", "mcp:write", "mcp:full", "files:list", "files:read", "files:write", "files:delete");
        String code = approve(clientId, query(consentPage).get("state"), "mcp:full", 30, UNLISTED_CALLBACK);
        JsonNode issued = exchange(clientId, code, UNLISTED_CALLBACK, verifier, 200);

        assertThat(issued.path("scope").asString()).isEqualTo("mcp:full");
        assertThat(onlyGrant().getFilePermissions()).isEqualTo(FilePermissions.ON_CURRENT_FILE);
    }

    /** The consent page is told where this request sends the code, and why it may. */
    @Test
    void theConsentPageLearnsThisRequestsRedirectAndWhyItIsAllowed() throws Exception {
        trust(session, UNLISTED_CALLBACK, 200);
        // Registered with Claude's callback too, which the page must not mistake for this request's.
        String clientId = registerMany(CLAUDE_CALLBACK, UNLISTED_CALLBACK);
        String state = query(consentPage(clientId, UNLISTED_CALLBACK, "s".repeat(43), "mcp:read"))
                .get("state");

        JsonNode trusted = describeConsent(clientId, state, session, 200);
        assertThat(trusted.path("redirectHost").asString()).isEqualTo("my-agent.example");
        assertThat(trusted.path("redirectBasis").asString()).isEqualTo("TRUSTED");
        assertThat(trusted.path("trustedSince").isMissingNode()
                        || trusted.path("trustedSince").isNull())
                .isFalse();
        assertThat(texts(trusted.path("redirectHosts"))).containsExactlyInAnyOrder("claude.ai", "my-agent.example");

        String claudeState = query(consentPage(clientId, CLAUDE_CALLBACK, "c".repeat(43), "mcp:read"))
                .get("state");
        JsonNode allowlisted = describeConsent(clientId, claudeState, session, 200);
        assertThat(allowlisted.path("redirectBasis").asString()).isEqualTo("ALLOWLISTED");
        assertThat(allowlisted.path("redirectHost").asString()).isEqualTo("claude.ai");

        // Another user's view of the same pending consent is not found.
        describeConsent(clientId, state, signedInSession(newUser("oauth-stranger")), 404);
        describeConsent(clientId, "not-a-state", session, 404);
    }

    @Test
    void anotherUsersTrustDoesNotCount() throws Exception {
        trust(signedInSession(newUser("oauth-other")), UNLISTED_CALLBACK, 200);
        String clientId = register(UNLISTED_CALLBACK);

        assertUntrustedPage(authorizeUnlisted(clientId, "mcp:read", session), UNLISTED_CALLBACK);
    }

    @Test
    void removingATrustedRedirectRevokesWhatWasApprovedThroughIt() throws Exception {
        String id = trust(session, UNLISTED_CALLBACK, 200).path("id").asString();
        connect(UNLISTED_CALLBACK, "mcp:read", 30);
        Connection claude = connect(CLAUDE_CALLBACK, "mcp:read", 30);

        untrust(session, id, 200);

        List<McpAccessToken> rows = grants.findAllByUserIdOrderByCreatedAtDesc(userId);
        assertThat(rows).hasSize(2);
        assertThat(rows).filteredOn(row -> row.getRevokedAt() == null).hasSize(1);
        assertThat(tokens.verify(claude.accessToken())).isPresent();
        // And the next sign-in through it is refused again.
        assertUntrustedPage(authorizeUnlisted(register(UNLISTED_CALLBACK), "mcp:read", session), UNLISTED_CALLBACK);
    }

    /** A code approved but not yet exchanged when the URI is removed never becomes a grant. */
    @Test
    void removingATrustedRedirectStopsACodeStillInFlight() throws Exception {
        String id = trust(session, UNLISTED_CALLBACK, 200).path("id").asString();
        String clientId = register(UNLISTED_CALLBACK);
        String verifier = "i".repeat(43);
        String code = authorizeAndConsent(clientId, UNLISTED_CALLBACK, verifier, "mcp:read", 30);

        untrust(session, id, 200);

        exchange(clientId, code, UNLISTED_CALLBACK, verifier, 400);
        assertThat(grants.findAllByUserIdOrderByCreatedAtDesc(userId)).isEmpty();
    }

    /** Adding and removing are in the activity log, with the URI, and with no token. */
    @Test
    void addingAndRemovingAreRecorded() throws Exception {
        String id = trust(session, UNLISTED_CALLBACK, 200).path("id").asString();
        untrust(session, id, 200);

        assertThat(auditRows.findAll())
                .filteredOn(row -> userId.equals(row.getUserId()))
                .extracting(AuditLogEntry::getAction, AuditLogEntry::getTarget, AuditLogEntry::getTokenId)
                .containsExactlyInAnyOrder(
                        tuple(TrustedRedirectUris.AUDIT_ADDED, UNLISTED_CALLBACK, null),
                        tuple(TrustedRedirectUris.AUDIT_REMOVED, UNLISTED_CALLBACK, null));
    }

    @Test
    void theTrustedListTakesOnlyWhatTheCheckCanCompare() throws Exception {
        trust(session, "http://my-agent.example/cb", 400);
        trust(session, "https://my-agent.example/cb#fragment", 400);
        trust(session, "https://user@my-agent.example/cb", 400);
        trust(session, "https://my-agent.example/" + "a".repeat(2000), 400);
        // Spring reads these hosts literally, where the browser decodes or refuses them.
        trust(session, "https://good.example%2eevil.example/cb", 400);
        trust(session, "https://my_agent.example/cb", 400);
        // Already open to every account.
        trust(session, CLAUDE_CALLBACK, 400);

        String first = trust(session, "https://a0.example/cb", 200).path("id").asString();
        assertThat(trust(session, " https://a0.example/cb ", 200).path("id").asString())
                .isEqualTo(first);
        for (int i = 1; i < TrustedRedirectUris.MAX_PER_USER; i++) {
            trust(session, "https://a" + i + ".example/cb", 200);
        }
        trust(session, "https://one-too-many.example/cb", 409);

        JsonNode listed = json.readTree(
                mvc.perform(get("/api/mcp/oauth/trusted-redirect-uris").session(session))
                        .andReturn()
                        .getResponse()
                        .getContentAsString());
        assertThat(listed.size()).isEqualTo(TrustedRedirectUris.MAX_PER_USER);
        assertThat(listed.get(0).path("host").asString()).isEqualTo("a0.example");

        // Someone else's id is not found, exactly as an id that does not exist.
        MockHttpSession stranger = signedInSession(newUser("oauth-stranger"));
        for (String id : List.of(first, UUID.randomUUID().toString())) {
            untrust(stranger, id, 404);
        }
    }

    /** What no user could trust cannot register either, so no client is stranded on a dead page. */
    @Test
    void registrationRefusesAnHttpsRedirectNoUserCouldTrust() throws Exception {
        for (String uri : List.of(
                "https://my-agent.example/" + "a".repeat(2000),
                "https://good.example%2eevil.example/cb",
                "https://my_agent.example/cb")) {
            MockHttpServletResponse response = mvc.perform(post("/oauth/register")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(json.writeValueAsString(Map.of(
                                    "client_name", "Agent",
                                    "redirect_uris", List.of(uri),
                                    "token_endpoint_auth_method", "none"))))
                    .andReturn()
                    .getResponse();
            assertThat(response.getStatus()).as(uri).isEqualTo(400);
        }
    }

    private String newUser(String prefix) {
        String email = prefix + "-" + UUID.randomUUID() + "@example.com";
        User user = new User();
        user.setEmail(email);
        user.setAcceptedTermsOfService(true);
        users.save(user);
        return email;
    }

    /** An authorize request for {@link #UNLISTED_CALLBACK}; signed out when {@code as} is null. */
    private MockHttpServletResponse authorizeUnlisted(String clientId, String scope, MockHttpSession as)
            throws Exception {
        MockHttpServletRequestBuilder request =
                authorizeRequest(clientId, UNLISTED_CALLBACK, challengeOf("v".repeat(43)), scope);
        return mvc.perform(as == null ? request : request.session(as))
                .andReturn()
                .getResponse();
    }

    private String registerMany(String... redirectUris) throws Exception {
        MockHttpServletResponse response = mvc.perform(post("/oauth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of(
                                "client_name", "Agent",
                                "redirect_uris", List.of(redirectUris),
                                "token_endpoint_auth_method", "none"))))
                .andReturn()
                .getResponse();
        assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(201);
        return json.readTree(response.getContentAsString()).path("client_id").asString();
    }

    private JsonNode describeConsent(String clientId, String state, MockHttpSession as, int status) throws Exception {
        MockHttpServletResponse response = mvc.perform(get("/api/mcp/oauth/clients")
                        .param("clientId", clientId)
                        .param("state", state)
                        .session(as))
                .andReturn()
                .getResponse();
        assertThat(response.getStatus()).isEqualTo(status);
        return status == 200 ? json.readTree(response.getContentAsString()) : null;
    }

    private JsonNode trust(MockHttpSession as, String uri, int status) throws Exception {
        MockHttpServletResponse response = mvc.perform(post("/api/mcp/oauth/trusted-redirect-uris")
                        .session(as)
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(Map.of("uri", uri))))
                .andReturn()
                .getResponse();
        assertThat(response.getStatus())
                .as(uri + ": " + response.getContentAsString())
                .isEqualTo(status);
        return status == 200 ? json.readTree(response.getContentAsString()) : null;
    }

    private void untrust(MockHttpSession as, String id, int status) throws Exception {
        assertThat(mvc.perform(delete("/api/mcp/oauth/trusted-redirect-uris/" + id)
                                .session(as)
                                .with(csrf()))
                        .andReturn()
                        .getResponse()
                        .getStatus())
                .isEqualTo(status);
    }

    private static void assertUntrustedPage(MockHttpServletResponse response, String uri) {
        assertThat(response.getStatus()).isEqualTo(302);
        URI page = URI.create(response.getHeader(HttpHeaders.LOCATION));
        assertThat(page.getHost()).isNull();
        assertThat(page.getPath()).isEqualTo("/mcp/connect");
        assertThat(query(page)).containsKey("untrusted_redirect_uri");
        assertThat(query(page).keySet()).isSubsetOf("untrusted_redirect_uri", "retry");
        assertThat(query(page).get("untrusted_redirect_uri")).isEqualTo(uri);
    }

    // ----- the flow -----

    record Connection(
            String clientId, String code, String verifier, String accessToken, String refreshToken, String scope) {}

    private Connection connect(String redirectUri, String grantedScope, int days) throws Exception {
        return connectAs(register(redirectUri), redirectUri, grantedScope, days);
    }

    private Connection connectAs(String clientId, String redirectUri, String grantedScope, int days) throws Exception {
        String verifier = Base64Url.encode(UUID.randomUUID().toString().getBytes(StandardCharsets.UTF_8))
                + Base64Url.encode(UUID.randomUUID().toString().getBytes(StandardCharsets.UTF_8));
        String code = authorizeAndConsent(clientId, redirectUri, verifier, grantedScope, days);
        JsonNode tokenResponse = exchange(clientId, code, redirectUri, verifier, 200);
        return new Connection(
                clientId,
                code,
                verifier,
                tokenResponse.path("access_token").asString(),
                tokenResponse.path("refresh_token").asString(),
                tokenResponse.path("scope").asString());
    }

    private String register(String redirectUri) throws Exception {
        MockHttpServletResponse response = mvc.perform(post("/oauth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"client_name\":\"Claude\",\"redirect_uris\":[\"" + redirectUri + "\"],"
                                + "\"grant_types\":[\"authorization_code\",\"refresh_token\"],"
                                + "\"response_types\":[\"code\"],\"token_endpoint_auth_method\":\"none\"}"))
                .andReturn()
                .getResponse();
        assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(201);
        return json.readTree(response.getContentAsString()).path("client_id").asString();
    }

    private String authorizeAndConsent(
            String clientId, String redirectUri, String verifier, String grantedScope, int days) throws Exception {
        URI consentPage = consentPage(clientId, redirectUri, verifier, "mcp:read mcp:write mcp:full");
        return approve(clientId, query(consentPage).get("state"), grantedScope, days, redirectUri);
    }

    /** Authorize as the signed-in user, then follow the bounce to the web app's consent page. */
    private URI consentPage(String clientId, String redirectUri, String verifier, String scope) throws Exception {
        MockHttpServletResponse toConsent = mvc.perform(
                        authorizeRequest(clientId, registeredForm(redirectUri), challengeOf(verifier), scope)
                                .session(session))
                .andReturn()
                .getResponse();
        assertThat(toConsent.getStatus()).as(toConsent.getContentAsString()).isEqualTo(302);
        URI bounce = URI.create(toConsent.getHeader(HttpHeaders.LOCATION));
        assertThat(bounce.getPath()).isEqualTo("/oauth/consent");
        MockHttpServletResponse bounced =
                mvc.perform(get(bounce).session(session)).andReturn().getResponse();
        assertThat(bounced.getStatus()).isEqualTo(302);
        URI consentPage = URI.create(bounced.getHeader(HttpHeaders.LOCATION));
        assertThat(consentPage.getPath()).isEqualTo("/mcp/connect");
        return consentPage;
    }

    /** The consent page's approval, which the framework answers with a redirect to the client. */
    private String approve(String clientId, String internalState, String grantedScope, int days, String redirectUri)
            throws Exception {
        MockHttpServletResponse back = mvc.perform(post("/oauth/authorize")
                        .session(session)
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .param("client_id", clientId)
                        .param("state", internalState)
                        .param("scope", grantedScope.split(" "))
                        .param("expires_in_days", String.valueOf(days)))
                .andReturn()
                .getResponse();
        assertThat(back.getStatus()).as(back.getContentAsString()).isEqualTo(302);
        URI callback = URI.create(back.getHeader(HttpHeaders.LOCATION));
        assertThat(callback.toString()).startsWith(registeredForm(redirectUri));
        assertThat(query(callback).get("state")).isEqualTo("client-state");
        // RFC 9207, on every approval this suite makes (IssuerIdentifiedResponses).
        assertThat(query(callback).get("iss")).isEqualTo("http://localhost");
        return query(callback).get("code");
    }

    /** The redirect Claude Code sends on this run, on a port the registration never named. */
    private static String registeredForm(String redirectUri) {
        return redirectUri.equals(CLAUDE_CODE_CALLBACK) ? "http://localhost:61999/callback" : redirectUri;
    }

    private MockHttpServletRequestBuilder authorizeRequest(
            String clientId, String redirectUri, String challenge, String scope) {
        // The framework reads these from the query string itself, which .param() never writes.
        String uri = UriComponentsBuilder.fromPath("/oauth/authorize")
                .queryParam("response_type", "code")
                .queryParam("client_id", clientId)
                .queryParam("redirect_uri", redirectUri)
                .queryParamIfPresent("scope", Optional.ofNullable(scope))
                .queryParam("state", "client-state")
                .queryParam("code_challenge", challenge)
                .queryParam("code_challenge_method", "S256")
                .encode()
                .build()
                .toUriString();
        return get(URI.create(uri));
    }

    private static String[] texts(JsonNode node, String... fields) {
        return java.util.Arrays.stream(fields).map(f -> node.path(f).asString()).toArray(String[]::new);
    }

    private static MockHttpServletRequestBuilder withState(MockHttpServletRequestBuilder request, String state) {
        return request.with(r -> {
            r.setQueryString(r.getQueryString().replace("state=client-state", "state=" + state));
            r.setParameter("state", state);
            return r;
        });
    }

    private static MockHttpServletRequestBuilder withResource(MockHttpServletRequestBuilder request, String resource) {
        return request.with(r -> {
            r.setQueryString(r.getQueryString() + "&resource=" + URLEncoder.encode(resource, StandardCharsets.UTF_8));
            r.setParameter("resource", resource);
            return r;
        });
    }

    private JsonNode exchange(String clientId, String code, String redirectUri, String verifier, int status)
            throws Exception {
        MockHttpServletResponse response = mvc.perform(post("/oauth/token")
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .param("grant_type", "authorization_code")
                        .param("code", code)
                        .param("redirect_uri", registeredForm(redirectUri))
                        .param("client_id", clientId)
                        .param("code_verifier", verifier))
                .andReturn()
                .getResponse();
        assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(status);
        return json.readTree(response.getContentAsString());
    }

    private JsonNode refresh(String refreshToken, String clientId, int status) throws Exception {
        MockHttpServletResponse response = mvc.perform(post("/oauth/token")
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .param("grant_type", "refresh_token")
                        .param("refresh_token", refreshToken)
                        .param("client_id", clientId))
                .andReturn()
                .getResponse();
        assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(status);
        if (status == 400) {
            assertThat(json.readTree(response.getContentAsString())
                            .path("error")
                            .asString())
                    .isEqualTo("invalid_grant");
        }
        return json.readTree(response.getContentAsString());
    }

    // ----- helpers -----

    private McpAccessToken onlyGrant() {
        List<McpAccessToken> rows = grants.findAllByUserIdOrderByCreatedAtDesc(userId);
        assertThat(rows).hasSize(1);
        return rows.get(0);
    }

    private static List<String> texts(JsonNode array) {
        return array.valueStream().map(JsonNode::asString).toList();
    }

    /** Every column of every stored row, flattened to text. */
    private static String dump(List<?> rows) throws Exception {
        StringBuilder out = new StringBuilder();
        for (Object row : rows) {
            for (Field f : row.getClass().getDeclaredFields()) {
                f.setAccessible(true);
                out.append(f.get(row)).append('\n');
            }
        }
        return out.toString();
    }
}
