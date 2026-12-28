package com.streamvessel.be.assistant.aiservice;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.security.outbound.AiServiceEndpointPolicy;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Both wire formats against a fake AI service on loopback, which the test-only policy allows. */
@ExtendWith(OutputCaptureExtension.class)
class AiServiceClientsTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();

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

    private static ChatRequest conversation() {
        ToolCall earlier = new ToolCall("call_0", "list_buckets", JSON.readTree("{\"connectionId\":\"c\"}"));
        return new ChatRequest(
                "You help with files.",
                List.of(
                        new ChatTurn.UserText("What is in my bucket?"),
                        new ChatTurn.ModelReply("Looking.", List.of(earlier)),
                        new ChatTurn.ToolOutcome("call_0", "[\"photos\"]", false)),
                List.of(new ToolSpec("list_buckets", "Lists buckets.", JSON.readTree("{\"type\":\"object\"}"))),
                1024);
    }

    @Test
    void anthropicSendsTheConversationAndReadsAToolCall() {
        fake.answering(200, """
                {"model":"claude-x","stop_reason":"tool_use","content":[
                  {"type":"text","text":"Listing."},
                  {"type":"tool_use","id":"toolu_1","name":"list_objects","input":{"bucket":"photos"}}]}""");

        ModelAnswer answer = clients.send(anthropicAtFake(), conversation());

        assertThat(answer.text()).isEqualTo("Listing.");
        assertThat(answer.toolCalls()).singleElement().satisfies(call -> {
            assertThat(call.id()).isEqualTo("toolu_1");
            assertThat(call.name()).isEqualTo("list_objects");
            assertThat(call.arguments().path("bucket").asString()).isEqualTo("photos");
        });
        FakeAiService.Received sent = fake.last();
        assertThat(sent.path()).isEqualTo("/v1/messages");
        assertThat(sent.headers().get("X-api-key")).containsExactly("k");
        assertThat(sent.headers().get("Anthropic-version")).containsExactly(AnthropicMessagesClient.API_VERSION);
        JsonNode body = JSON.readTree(sent.body());
        assertThat(body.path("system").asString()).isEqualTo("You help with files.");
        assertThat(body.path("messages")).hasSize(3);
        assertThat(body.path("messages")
                        .path(1)
                        .path("content")
                        .path(1)
                        .path("type")
                        .asString())
                .isEqualTo("tool_use");
        assertThat(body.path("messages").path(2).path("role").asString()).isEqualTo("user");
        assertThat(body.path("messages")
                        .path(2)
                        .path("content")
                        .path(0)
                        .path("type")
                        .asString())
                .isEqualTo("tool_result");
        assertThat(body.has("tool_choice"))
                .as("newer models refuse a forced tool choice")
                .isFalse();
        assertThat(body.path("tools").path(0).path("input_schema").path("type").asString())
                .isEqualTo("object");
    }

    @Test
    void openAiSendsTheConversationAndReadsAToolCall() {
        fake.answering(200, """
                {"model":"gpt-x","choices":[{"finish_reason":"tool_calls","message":{"role":"assistant","content":null,
                  "tool_calls":[{"id":"call_1","type":"function","function":{"name":"list_objects","arguments":"{\\"bucket\\":\\"photos\\"}"}}]}}]}""");

        ModelAnswer answer = clients.send(
                AiServiceEndpoint.of(AiServiceKind.OPENAI_COMPATIBLE, fake.url("/v1"), "m", "k"), conversation());

        assertThat(answer.text()).isEmpty();
        assertThat(answer.toolCalls()).singleElement().satisfies(call -> {
            assertThat(call.name()).isEqualTo("list_objects");
            assertThat(call.arguments().path("bucket").asString()).isEqualTo("photos");
        });
        FakeAiService.Received sent = fake.last();
        assertThat(sent.path()).isEqualTo("/v1/chat/completions");
        assertThat(sent.headers().get("Authorization")).containsExactly("Bearer k");
        JsonNode body = JSON.readTree(sent.body());
        assertThat(body.path("max_tokens").asInt()).isEqualTo(1024);
        assertThat(body.path("messages").path(0).path("role").asString()).isEqualTo("system");
        assertThat(body.path("messages")
                        .path(2)
                        .path("tool_calls")
                        .path(0)
                        .path("function")
                        .path("arguments")
                        .asString())
                .isEqualTo("{\"connectionId\":\"c\"}");
        assertThat(body.path("messages").path(3).path("role").asString()).isEqualTo("tool");
        assertThat(body.has("tool_choice")).isFalse();
        assertThat(body.path("tools").path(0).path("function").path("name").asString())
                .isEqualTo("list_buckets");
    }

    @Test
    void eachCallLogsItsTimeAndTheTokensTheServiceReported(CapturedOutput output) {
        fake.answering(200, """
                {"model":"claude-x","stop_reason":"end_turn","content":[{"type":"text","text":"Done."}],
                 "usage":{"input_tokens":1200,"output_tokens":340}}""");

        ModelAnswer answer = clients.send(anthropicAtFake(), conversation());

        assertThat(answer.usage()).isEqualTo(new TokenUsage(1200L, 340L));
        assertThat(output)
                .containsPattern("AI service call answered \\(kind=ANTHROPIC, model=m, answeredModel=claude-x, ms=\\d+,"
                        + " inputTokens=1200, outputTokens=340, maxTokens=1024, cutShort=false, toolCalls=0\\)");
    }

    @Test
    void aModelNameCannotStartANewLogLine() {
        assertThat(AiServiceClients.oneLine("gpt\nINFO forged\r")).isEqualTo("gpt?INFO forged?");
    }

    @Test
    void openAiTokenCountsAreReadUnderTheirOwnNames() {
        fake.answering(200, """
                {"model":"gpt-x","choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"Done."}}],
                 "usage":{"prompt_tokens":900,"completion_tokens":2100}}""");

        ModelAnswer answer = clients.send(
                AiServiceEndpoint.of(AiServiceKind.OPENAI_COMPATIBLE, fake.url("/v1"), "m", "k"), conversation());

        assertThat(answer.usage()).isEqualTo(new TokenUsage(900L, 2100L));
    }

    @Test
    void aServiceThatReportsNoTokensIsLoggedWithoutCounts(CapturedOutput output) {
        fake.answering(200, """
                {"model":"local","choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"Done."}}]}""");

        ModelAnswer answer = clients.send(
                AiServiceEndpoint.of(AiServiceKind.OPENAI_COMPATIBLE, fake.url("/v1"), "m", "k"), conversation());

        assertThat(answer.usage()).isEqualTo(TokenUsage.UNREPORTED);
        assertThat(output).contains("inputTokens=null, outputTokens=null");
    }

    @Test
    void aFailedCallIsLoggedWithItsCodeAndTime(CapturedOutput output) {
        fake.answering(429, "{\"error\":{\"message\":\"slow down\"}}");

        assertThatThrownBy(() -> clients.send(anthropicAtFake(), conversation()))
                .isInstanceOf(AiServiceException.class);

        assertThat(output)
                .containsPattern("AI service call failed \\(kind=ANTHROPIC, model=m, ms=\\d+, maxTokens=1024,"
                        + " code=AiServiceRateLimited, status=429\\)");
    }

    @Test
    void aRejectedKeyIsItsOwnCodeWithTheServicesWords() {
        fake.answering(401, "{\"error\":{\"type\":\"authentication_error\",\"message\":\"invalid x-api-key\"}}");

        assertThatThrownBy(() -> clients.send(anthropicAtFake(), conversation()))
                .isInstanceOfSatisfying(AiServiceException.class, e -> {
                    assertThat(e.code()).isEqualTo(AiServiceErrorCode.AiServiceRejectedKey);
                    assertThat(e.status()).isEqualTo(401);
                    assertThat(e.getMessage()).isEqualTo("invalid x-api-key");
                });
    }

    @Test
    void eachFailureMapsToTheCodeTheWebAppActsOn() {
        assertCode(429, "{\"error\":{\"message\":\"slow down\"}}", AiServiceErrorCode.AiServiceRateLimited);
        assertCode(529, "{\"error\":{\"message\":\"overloaded\"}}", AiServiceErrorCode.AiServiceUnavailable);
        assertCode(
                400,
                "{\"error\":{\"message\":\"prompt is too long: 300000 tokens\"}}",
                AiServiceErrorCode.ContextTooLong);
        assertCode(
                400,
                "{\"error\":{\"message\":\"This model's maximum context length is 8192\",\"code\":\"context_length_exceeded\"}}",
                AiServiceErrorCode.ContextTooLong);
        assertCode(
                400, "{\"error\":{\"message\":\"model does not support tools\"}}", AiServiceErrorCode.ToolsUnsupported);
        assertCode(404, "{\"error\":{\"message\":\"model not found\"}}", AiServiceErrorCode.AiServiceRefused);
    }

    @Test
    void onlyAModelThatCannotUseToolsIsToolsUnsupported() {
        assertCode(
                400,
                "{\"error\":{\"message\":\"registry.ollama.ai/library/gemma:2b does not support tools\"}}",
                AiServiceErrorCode.ToolsUnsupported);
        assertCode(
                400,
                "{\"error\":{\"message\":\"Function calling is not enabled for this model\"}}",
                AiServiceErrorCode.ToolsUnsupported);
        assertCode(
                400,
                "{\"error\":{\"message\":\"Unsupported parameter: 'tools' is not supported with this model.\"}}",
                AiServiceErrorCode.ToolsUnsupported);
        assertCode(
                404,
                "{\"error\":{\"message\":\"No endpoints found that support tool use.\"}}",
                AiServiceErrorCode.ToolsUnsupported);
        assertCode(
                400,
                "{\"error\":{\"message\":\"Unsupported parameter: tools for model x\"}}",
                AiServiceErrorCode.ToolsUnsupported);
        assertCode(400, "{\"error\":{\"message\":\"tools not supported\"}}", AiServiceErrorCode.ToolsUnsupported);
    }

    @Test
    void aComplaintAboutOurToolsOrParametersIsRefusedInTheServicesOwnWords() {
        assertRefused("tools.3.input_schema: keyword 'oneOf' is not supported");
        assertRefused("tool_choice: type \\\"tool\\\" and \\\"any\\\" are not supported for this model.");
        assertRefused("tools.0.custom.strict: unsupported value");
        assertRefused("Unsupported parameter: 'parallel_tool_calls' is not supported with this model.");
    }

    private void assertRefused(String message) {
        fake.answering(400, "{\"error\":{\"message\":\"" + message + "\"}}");
        assertThatThrownBy(() -> clients.send(anthropicAtFake(), conversation()))
                .isInstanceOfSatisfying(AiServiceException.class, e -> {
                    assertThat(e.code()).isEqualTo(AiServiceErrorCode.AiServiceRefused);
                    assertThat(e.getMessage()).isEqualTo(message.replace("\\\"", "\""));
                });
    }

    private void assertCode(int status, String body, AiServiceErrorCode code) {
        fake.answering(status, body);
        assertThatThrownBy(() -> clients.send(anthropicAtFake(), conversation()))
                .isInstanceOfSatisfying(
                        AiServiceException.class, e -> assertThat(e.code()).isEqualTo(code));
    }

    @Test
    void aCallWithNoAnswerSaysWhyInWordsTheUserCanActOn() {
        AiServiceProperties limits = TestAiServiceProperties.defaults();
        assertThat(AiServiceHttp.noAnswerReason(new SocketTimeoutException("Read timed out"), false, limits))
                .isEqualTo("The AI service sent nothing for 3 minutes. A model that thinks at length can take that"
                        + " long on one step. Try again.");
        assertThat(AiServiceHttp.noAnswerReason(new SocketTimeoutException("Read timed out"), true, limits))
                .isEqualTo("The AI service took longer than 5 minutes to answer.");
        assertThat(AiServiceHttp.noAnswerReason(new ConnectException("Connection refused"), false, limits))
                .isEqualTo("The AI service did not answer: Connection refused");
        assertThat(AiServiceHttp.inWords(Duration.ofSeconds(90))).isEqualTo("90 seconds");
        assertThat(AiServiceHttp.inWords(Duration.ofMinutes(1))).isEqualTo("1 minute");
    }

    @Test
    void anOpenAiCompatibleErrorInsideA200IsRefused() {
        fake.answering(200, "{\"error\":\"model is loading\"}");

        assertThatThrownBy(() -> clients.send(
                        AiServiceEndpoint.of(AiServiceKind.OPENAI_COMPATIBLE, fake.url("/v1"), "m", "k"),
                        conversation()))
                .isInstanceOfSatisfying(AiServiceException.class, e -> {
                    assertThat(e.code()).isEqualTo(AiServiceErrorCode.AiServiceRefused);
                    assertThat(e.getMessage()).isEqualTo("model is loading");
                });
    }

    @Test
    void theProductionPolicyRefusesLoopbackBeforeAnyRequest() throws Exception {
        AiServiceHttp guarded =
                new AiServiceHttp(new AiServiceEndpointPolicy(List.of()), TestAiServiceProperties.defaults());
        try {
            assertThatThrownBy(() -> guarded.postJson(fake.url("/v1/messages"), Map.of(), new byte[0]))
                    .isInstanceOfSatisfying(
                            AiServiceException.class,
                            e -> assertThat(e.code()).isEqualTo(AiServiceErrorCode.AiServiceRefused));
            assertThat(fake.received).isEmpty();
        } finally {
            guarded.destroy();
        }
    }

    @Test
    void aRedirectIsNotFollowed() {
        fake.answering(302, "");

        assertThatThrownBy(() -> clients.send(anthropicAtFake(), conversation()))
                .isInstanceOfSatisfying(
                        AiServiceException.class, e -> assertThat(e.status()).isEqualTo(302));
        assertThat(fake.received).hasSize(1);
    }

    @Test
    void theKeyNeverAppearsInTheEndpointsText() {
        assertThat(AiServiceEndpoint.of(AiServiceKind.OPENAI, null, "gpt", "sk-secret")
                        .toString())
                .doesNotContain("sk-secret");
    }

    private AiServiceEndpoint anthropicAtFake() {
        return new AiServiceEndpoint(AiServiceKind.ANTHROPIC, fake.url(""), "m", "k");
    }

    @Test
    void aCancelledRunsCallIsAbortedAtOnce() throws Exception {
        fake.answeringAfter(10_000, 200, "{}");
        java.util.concurrent.atomic.AtomicReference<Throwable> failure =
                new java.util.concurrent.atomic.AtomicReference<>();
        Thread run = Thread.ofVirtual().start(() -> {
            try {
                http.postJson(fake.url("/v1/messages"), java.util.Map.of(), "{}".getBytes());
            } catch (Throwable e) {
                failure.set(e);
            }
        });
        while (fake.requests() == 0) {
            Thread.sleep(10);
        }

        long started = System.nanoTime();
        http.abortCallOf(run);
        run.join(5_000);

        assertThat(run.isAlive()).isFalse();
        assertThat(java.time.Duration.ofNanos(System.nanoTime() - started)).isLessThan(java.time.Duration.ofSeconds(5));
        assertThat(failure.get()).isInstanceOf(AiServiceException.class);
    }
}
