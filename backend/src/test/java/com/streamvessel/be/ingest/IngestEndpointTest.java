package com.streamvessel.be.ingest;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.hamcrest.Matchers.anEmptyMap;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.is;
import static org.hamcrest.Matchers.matchesPattern;
import static org.hamcrest.Matchers.startsWith;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.ingest.dto.CreateLogAgentRequest;
import com.streamvessel.be.ingest.dto.CreatedLogAgentDto;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.security.client.ClientTokenService;
import com.streamvessel.be.service.account.S3ConnectionService;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import org.springframework.web.server.ResponseStatusException;

/**
 * The agent-facing routes through the real security chain, on H2. Presigning against a custom
 * endpoint is local, so no storage backend is needed; the bytes-reach-the-bucket half is IngestIT
 * and IngestE2ETest. Neither csrf() nor user() is used, which would poison the shared context.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
class IngestEndpointTest {

    private static final String SHA256 = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private UserRepository users;

    @Autowired
    private S3ConnectionRepository connections;

    @Autowired
    private EncryptorService encryptor;

    @Autowired
    private LogAgentService agentService;

    @Autowired
    private S3ConnectionService connectionService;

    @Autowired
    private ClientTokenService clientTokens;

    private MockMvc mvc;
    private Long userId;
    private S3ConnectionEntity connection;

    @BeforeEach
    void setUp() {
        mvc = MockMvcBuilders.webAppContextSetup(context)
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build();
        User user = new User();
        user.setEmail("ingest-" + UUID.randomUUID() + "@example.com");
        user.setAcceptedTermsOfService(true);
        userId = users.save(user).getId();
        connection = new S3ConnectionEntity();
        connection.setUserId(userId);
        connection.setConnectionName("logs");
        connection.setAccessKey("AKIAEXAMPLE");
        String salt = encryptor.createSalt();
        connection.setSalt(salt);
        connection.setSecretKey(encryptor.encrypt("secret-value", salt));
        connection.setServiceEndpoint("https://storage.streamvessel.test");
        connection = connections.save(connection);
    }

    private CreatedLogAgentDto createAgent() {
        return agentService.create(
                userId, new CreateLogAgentRequest(connection.getId(), "logs-bucket", "/agents/", "web", null, null));
    }

    private static String basic(String id, String secret) {
        return "Basic " + Base64.getEncoder().encodeToString((id + ":" + secret).getBytes(StandardCharsets.UTF_8));
    }

    private String token(CreatedLogAgentDto created) throws Exception {
        String body = mvc.perform(post("/ingest/oauth/token")
                        .header(HttpHeaders.AUTHORIZATION, basic(created.clientId(), created.clientSecret()))
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .content("grant_type=client_credentials"))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();
        return JsonPath.read(body, "$.access_token");
    }

    private ResultActions upload(String token, String json) throws Exception {
        return mvc.perform(post("/ingest/uploads")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(json));
    }

    private static String uploadJson(String instance) {
        return """
                {"instance":"%s","startTs":"%s","endTs":"%s","sha256":"%s"}
                """.formatted(instance, java.time.Instant.now().minusSeconds(300), java.time.Instant.now(), SHA256);
    }

    /** No CSRF token anywhere: the ingest chain claims the route before the catch-all could 403 it. */
    @Test
    void theTokenEndpointIssuesABearerForBasicAndFormCredentialsWithoutCsrf() throws Exception {
        CreatedLogAgentDto created = createAgent();

        mvc.perform(post("/ingest/oauth/token")
                        .header(HttpHeaders.AUTHORIZATION, basic(created.clientId(), created.clientSecret()))
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .content("grant_type=client_credentials"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"))
                .andExpect(jsonPath("$.access_token", startsWith("svla_")))
                .andExpect(jsonPath("$.token_type", is("Bearer")))
                .andExpect(jsonPath("$.expires_in", is(900)));

        mvc.perform(post("/ingest/oauth/token")
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .param("grant_type", "client_credentials")
                        .param("client_id", created.clientId())
                        .param("client_secret", created.clientSecret()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.access_token", startsWith("svla_")));
    }

    @Test
    void badClientCredentialsAreInvalidClientWithABasicChallenge() throws Exception {
        CreatedLogAgentDto created = createAgent();

        mvc.perform(post("/ingest/oauth/token")
                        .header(HttpHeaders.AUTHORIZATION, basic(created.clientId(), "svas_wrong"))
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .content("grant_type=client_credentials"))
                .andExpect(status().isUnauthorized())
                .andExpect(header().string(HttpHeaders.WWW_AUTHENTICATE, startsWith("Basic")))
                .andExpect(jsonPath("$.error", is("invalid_client")));

        mvc.perform(post("/ingest/oauth/token")
                        .header(HttpHeaders.AUTHORIZATION, basic(created.clientId(), created.clientSecret()))
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .content("grant_type=password"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error", is("unsupported_grant_type")));
    }

    /** Refused before the limiter or the database: its keys come from the client id. */
    @Test
    void aClientIdThatCannotBeOneIsInvalidClient() throws Exception {
        mvc.perform(post("/ingest/oauth/token")
                        .header(HttpHeaders.AUTHORIZATION, basic("x".repeat(4096), "svas_anything"))
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .content("grant_type=client_credentials"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error", is("invalid_client")));
    }

    @Test
    void aThirdLiveSecretIsRefused() {
        CreatedLogAgentDto created = createAgent();
        UUID agentId = created.agent().id();

        agentService.addSecret(userId, agentId, null);

        assertThatThrownBy(() -> agentService.addSecret(userId, agentId, null))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("409");
        assertThat(agentService.list(userId).getFirst().secrets()).hasSize(2);
    }

    /** RFC 6749 §2.3.1: a secret in the URL would land in access logs. */
    @Test
    void aSecretInTheQueryStringIsRefused() throws Exception {
        CreatedLogAgentDto created = createAgent();

        mvc.perform(post("/ingest/oauth/token?client_id=" + created.clientId() + "&client_secret="
                                + created.clientSecret())
                        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                        .content("grant_type=client_credentials"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error", is("invalid_request")));
    }

    /** As many slots as the minute's budget allows, not all or nothing. */
    @Test
    void aLeaseUnderALowUploadBudgetGetsWhatTheBudgetAllows() throws Exception {
        CreatedLogAgentDto created = agentService.create(
                userId,
                new CreateLogAgentRequest(
                        connection.getId(), "logs-bucket", "agents", "low", new IngestLimits(3, null), null));
        String token = token(created);

        mvc.perform(post("/ingest/leases")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"instance\":\"web-1\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.slots", hasSize(3)))
                .andExpect(jsonPath("$.max", is(8)));
    }

    /** JSON, never a login redirect — an agent cannot follow one. */
    @Test
    void aMissingOrBadBearerIsAJson401() throws Exception {
        mvc.perform(post("/ingest/uploads")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isUnauthorized())
                .andExpect(header().string(HttpHeaders.WWW_AUTHENTICATE, "Bearer"))
                .andExpect(jsonPath("$.error", is("invalid_token")));

        upload("svla_not-a-real-token", "{}")
                .andExpect(status().isUnauthorized())
                .andExpect(header().string(HttpHeaders.WWW_AUTHENTICATE, "Bearer error=\"invalid_token\""))
                .andExpect(jsonPath("$.error", is("invalid_token")));
    }

    @Test
    void anUploadAnswersAPresignedPutUnderTheAgentFolder() throws Exception {
        CreatedLogAgentDto created = createAgent();
        String token = token(created);
        UUID agentId = created.agent().id();

        upload(token, uploadJson("web-1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.key", startsWith("agents/" + agentId + "/web-1/")))
                .andExpect(jsonPath("$.key", containsString("_9f86d081.log.gz")))
                .andExpect(jsonPath("$.url", startsWith("https://storage.streamvessel.test/logs-bucket/agents/")))
                // Not AWS: no conditional writes, so nothing beyond Host is signed.
                .andExpect(jsonPath("$.headers", anEmptyMap()))
                // Both agents parse it as an ISO-8601 string, never epoch seconds.
                .andExpect(jsonPath(
                        "$.expiresAt", matchesPattern("\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z")));

        assertThat(agentService.list(userId).getFirst().instances())
                .extracting(instance -> instance.name())
                .containsExactly("web-1");
    }

    @Test
    void anUploadRefusesAnUnsafeInstanceAndABadChecksum() throws Exception {
        String token = token(createAgent());

        upload(token, uploadJson(".."))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error", is("invalid_instance")));
        upload(token, uploadJson("web-1").replace(SHA256, "not-hex"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error", is("invalid_request")));
    }

    /** Refused, not clamped: the key must not move between retries of one batch. */
    @Test
    void aWindowOutsideTheAcceptedRangeIsRefusedAndAnOldOneKeepsItsOwnKey() throws Exception {
        String token = token(createAgent());
        java.time.Instant twoDaysAgo = java.time.Instant.now().minus(java.time.Duration.ofDays(2));

        upload(token, """
                        {"instance":"web-1","startTs":"%s","endTs":"%s","sha256":"%s"}
                        """.formatted("2020-01-01T00:00:00Z", "2020-01-01T00:05:00Z", SHA256))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error", is("invalid_request")));
        upload(token, """
                        {"instance":"web-1","startTs":"%s","endTs":"%s","sha256":"%s"}
                        """.formatted(twoDaysAgo, twoDaysAgo.plusSeconds(60), SHA256))
                .andExpect(status().isOk())
                .andExpect(jsonPath(
                        "$.key",
                        containsString(java.time.format.DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss")
                                .withZone(java.time.ZoneOffset.UTC)
                                .format(twoDaysAgo))));
    }

    @Test
    void aRevokedAgentsTokenIsA403AgentRevoked() throws Exception {
        CreatedLogAgentDto created = createAgent();
        String token = token(created);

        agentService.revoke(userId, created.agent().id());

        upload(token, uploadJson("web-1"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error", is("agent_revoked")));
    }

    @Test
    void deletingTheConnectionRevokesItsAgents() throws Exception {
        CreatedLogAgentDto created = createAgent();
        String token = token(created);

        connectionService.deleteConnection(userId, connection.getId());

        upload(token, uploadJson("web-1"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error", is("agent_revoked")));
    }

    @Test
    void narrowingTheConnectionPastTheAgentFolderIsScopeChanged() throws Exception {
        String token = token(createAgent());

        connection.setBucketPath("logs-bucket/elsewhere/");
        connections.save(connection);

        upload(token, uploadJson("web-1"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error", is("scope_changed")));
    }

    @Test
    void deletingASecretKillsItsTokensAtOnce() throws Exception {
        CreatedLogAgentDto created = createAgent();
        String token = token(created);

        agentService.deleteSecret(
                userId,
                created.agent().id(),
                created.agent().secrets().getFirst().id());

        upload(token, uploadJson("web-1")).andExpect(status().isUnauthorized());
    }

    @Test
    void aLeaseTopsTheInstanceUpToTheSlotCapOnce() throws Exception {
        String token = token(createAgent());

        mvc.perform(post("/ingest/leases")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"instance\":\"web-1\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.slots", hasSize(8)))
                .andExpect(jsonPath("$.max", is(8)))
                .andExpect(jsonPath("$.slots[0].headers", anEmptyMap()));

        mvc.perform(post("/ingest/leases")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"instance\":\"web-1\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.slots", hasSize(0)))
                .andExpect(jsonPath("$.max", is(8)));
    }

    /** An agent token is not an account credential: on the account API it is merely anonymous. */
    @Test
    void anAgentTokenDoesNotReachTheAccountApi() throws Exception {
        String token = token(createAgent());

        mvc.perform(get("/api/ingest/agents").header(HttpHeaders.AUTHORIZATION, "Bearer " + token))
                .andExpect(status().isUnauthorized());
    }

    /** The extension's bearer reaches /api/**, but minting agent credentials needs the web session. */
    @Test
    void aClientTokenCanListButNotCreateAgents() throws Exception {
        createAgent();
        String clientToken = clientTokens.mint(userId).plaintext();

        mvc.perform(get("/api/ingest/agents").header(HttpHeaders.AUTHORIZATION, "Bearer " + clientToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(1)))
                .andExpect(jsonPath("$[0].secrets[0].id").exists());
        mvc.perform(post("/api/ingest/agents")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + clientToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"connectionId":"%s","bucket":"logs-bucket","prefix":"agents","name":"x"}
                                """.formatted(connection.getId())))
                .andExpect(status().isForbidden());
    }
}
