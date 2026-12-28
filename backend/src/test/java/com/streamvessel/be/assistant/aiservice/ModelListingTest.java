package com.streamvessel.be.assistant.aiservice;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.assistant.aiservice.dto.ListedModel;
import com.streamvessel.be.security.outbound.AiServiceEndpointPolicy;
import java.time.Instant;
import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Each wire format's list of models, against a fake AI service on loopback. */
class ModelListingTest {

    private FakeAiService fake;
    private AiServiceHttp http;
    private AiServiceClients clients;

    @BeforeEach
    void start() throws Exception {
        fake = new FakeAiService();
        http = new AiServiceHttp(new AiServiceEndpointPolicy(List.of("localhost")), TestAiServiceProperties.defaults());
        clients = new AiServiceClients(new AnthropicMessagesClient(http), new OpenAiChatCompletionsClient(http));
    }

    @AfterEach
    void stop() throws Exception {
        http.destroy();
        fake.close();
    }

    private AiServiceEndpoint anthropic() {
        return new AiServiceEndpoint(AiServiceKind.ANTHROPIC, fake.url(""), null, "sk-ant");
    }

    private AiServiceEndpoint openAi() {
        return new AiServiceEndpoint(AiServiceKind.OPENAI_COMPATIBLE, fake.url("/v1"), null, "sk-oa");
    }

    @Test
    void aListCancelledBeforeItsCallNeverMakesOneUntilTheCancelIsForgotten() {
        fake.answering(200, "{\"data\":[{\"id\":\"m\"}]}");
        Thread self = Thread.currentThread();

        http.cancelCallsOf(self);
        try {
            assertThatThrownBy(() -> clients.listModels(openAi()))
                    .isInstanceOfSatisfying(
                            AiServiceException.class,
                            e -> assertThat(e.code()).isEqualTo(AiServiceErrorCode.AiServiceUnavailable));
            assertThat(fake.all()).isEmpty();
        } finally {
            http.forgetCancel(self);
        }

        assertThat(clients.listModels(openAi())).extracting(ListedModel::id).containsExactly("m");
    }

    @Test
    void anthropicReadsEveryPageWithTheKey() {
        fake.answering(200, """
                        {"data":[{"id":"model-a","display_name":"Model A","created_at":"2026-10-01T00:00:00Z"}],
                         "has_more":true,"first_id":"model-a","last_id":"model-a"}""").answering(200, """
                        {"data":[{"id":"model-b","display_name":"Model B","created_at":"not a time"}],
                         "has_more":false,"last_id":"model-b"}""");

        List<ListedModel> models = clients.listModels(anthropic());

        assertThat(models)
                .containsExactly(
                        ListedModel.listed("model-a", "Model A", Instant.parse("2026-10-01T00:00:00Z")),
                        ListedModel.listed("model-b", "Model B", null));
        assertThat(fake.all())
                .extracting(FakeAiService.Received::method, FakeAiService.Received::path, FakeAiService.Received::query)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("GET", "/v1/models", "limit=1000"),
                        org.assertj.core.groups.Tuple.tuple("GET", "/v1/models", "limit=1000&after_id=model-a"));
        assertThat(fake.last().headers().get("X-api-key")).containsExactly("sk-ant");
        assertThat(fake.last().headers().get("Anthropic-version")).containsExactly(AnthropicMessagesClient.API_VERSION);
    }

    @Test
    void anthropicStopsAfterTheLastPageItReads() {
        for (int page = 0; page <= ModelListing.MAX_PAGES; page++) {
            fake.answering(
                    200,
                    "{\"data\":[{\"id\":\"model-" + page + "\"}],\"has_more\":true,\"last_id\":\"model-" + page
                            + "\"}");
        }

        List<ListedModel> models = clients.listModels(anthropic());

        assertThat(models).hasSize(ModelListing.MAX_PAGES);
        assertThat(fake.requests()).isEqualTo(ModelListing.MAX_PAGES);
    }

    @Test
    void anOpenAiCompatibleServiceAnswersItsWholeListAtOnce() {
        fake.answering(200, """
                {"object":"list","data":[
                  {"id":"llama-4","object":"model","created":1767225600,"owned_by":"me"},
                  {"id":"no-date","object":"model"},
                  {"object":"model","created":1}]}""");

        List<ListedModel> models = clients.listModels(openAi());

        assertThat(models)
                .containsExactly(
                        ListedModel.listed("llama-4", null, Instant.ofEpochSecond(1767225600)),
                        ListedModel.listed("no-date", null, null));
        assertThat(fake.last().method()).isEqualTo("GET");
        assertThat(fake.last().path()).isEqualTo("/v1/models");
        assertThat(fake.last().headers().get("Authorization")).containsExactly("Bearer sk-oa");
    }

    @Test
    void openRouterIsAskedOnlyForModelsThatTakeTools() {
        AiServiceEndpoint openRouter = new AiServiceEndpoint(
                AiServiceKind.OPENAI_COMPATIBLE, java.net.URI.create("https://openrouter.ai/api/v1"), null, "sk-or");
        java.net.URI asked = listingUrl(openRouter);

        assertThat(asked).hasToString("https://openrouter.ai/api/v1/models?supported_parameters=tools");
        assertThat(listingUrl(openAi())).hasToString(fake.url("/v1/models").toString());
    }

    @Test
    void openRoutersNameIsTheDisplayName() {
        fake.answering(200, """
                {"data":[{"id":"qwen/qwen3-coder","name":"Qwen: Qwen3 Coder","created":1767225600}]}""");

        assertThat(clients.listModels(openAi()))
                .containsExactly(
                        ListedModel.listed("qwen/qwen3-coder", "Qwen: Qwen3 Coder", Instant.ofEpochSecond(1767225600)));
    }

    /** The URL the client would ask, caught before it leaves: no request reaches openrouter.ai. */
    private java.net.URI listingUrl(AiServiceEndpoint endpoint) {
        java.util.concurrent.atomic.AtomicReference<java.net.URI> asked =
                new java.util.concurrent.atomic.AtomicReference<>();
        AiServiceHttp recording =
                new AiServiceHttp(
                        new AiServiceEndpointPolicy(List.of("localhost")), TestAiServiceProperties.defaults()) {
                    @Override
                    public Answer getJson(
                            java.net.URI url, java.util.Map<String, String> headers, java.time.Duration deadline) {
                        asked.set(url);
                        return new Answer(200, "{\"data\":[]}");
                    }
                };
        try {
            new OpenAiChatCompletionsClient(recording).listModels(endpoint);
            return asked.get();
        } finally {
            try {
                recording.destroy();
            } catch (Exception closing) {
                throw new IllegalStateException(closing);
            }
        }
    }

    @Test
    void aLongListIsCut() {
        String data = IntStream.range(0, ModelListing.MAX_MODELS + 5)
                .mapToObj(index -> "{\"id\":\"model-" + index + "\"}")
                .collect(Collectors.joining(","));
        fake.answering(200, "{\"data\":[" + data + "]}");

        assertThat(clients.listModels(openAi())).hasSize(ModelListing.MAX_MODELS);
    }

    @Test
    void aServiceWithNoListSaysSo() {
        fake.answering(404, "{\"error\":{\"message\":\"Not found\"}}");

        assertThatThrownBy(() -> clients.listModels(openAi())).isInstanceOfSatisfying(AiServiceException.class, e -> {
            assertThat(e.code()).isEqualTo(AiServiceErrorCode.ModelListUnavailable);
            assertThat(e.status()).isEqualTo(404);
        });
    }

    @Test
    void anAnswerThatIsNoListSaysSo() {
        fake.answering(200, "<html>a login page</html>");

        assertThatThrownBy(() -> clients.listModels(openAi()))
                .isInstanceOfSatisfying(
                        AiServiceException.class,
                        e -> assertThat(e.code()).isEqualTo(AiServiceErrorCode.ModelListUnavailable));
    }

    @Test
    void aWrongKeyStillReadsAsOne() {
        fake.answering(
                401,
                "{\"type\":\"error\",\"error\":{\"type\":\"authentication_error\",\"message\":\"invalid x-api-key\"}}");

        assertThatThrownBy(() -> clients.listModels(anthropic()))
                .isInstanceOfSatisfying(AiServiceException.class, e -> {
                    assertThat(e.code()).isEqualTo(AiServiceErrorCode.AiServiceRejectedKey);
                    assertThat(e.getMessage()).isEqualTo("invalid x-api-key");
                    assertThat(e.getMessage()).doesNotContain("sk-ant");
                });
    }

    @Test
    void aListIsAskedOnlyOfAnAddressThePolicyAllows() {
        AiServiceEndpoint privateAddress = new AiServiceEndpoint(
                AiServiceKind.OPENAI_COMPATIBLE, java.net.URI.create("http://10.0.0.1/v1"), null, "k");

        assertThatThrownBy(() -> clients.listModels(privateAddress))
                .isInstanceOfSatisfying(
                        AiServiceException.class,
                        e -> assertThat(e.code()).isEqualTo(AiServiceErrorCode.AiServiceRefused));
        assertThat(fake.requests()).isZero();
    }
}
