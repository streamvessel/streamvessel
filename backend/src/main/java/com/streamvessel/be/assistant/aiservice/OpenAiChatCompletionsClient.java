package com.streamvessel.be.assistant.aiservice;

import com.streamvessel.be.assistant.aiservice.dto.ListedModel;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import java.net.URI;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;
import tools.jackson.databind.node.StringNode;

/** OpenAI Chat Completions ({@code POST /chat/completions}), for OpenAI and compatible services. */
@Component
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
public class OpenAiChatCompletionsClient implements AiServiceClient {

    private final AiServiceHttp http;
    private final JsonMapper json = JsonMapper.builder().build();

    public OpenAiChatCompletionsClient(AiServiceHttp http) {
        this.http = http;
    }

    @Override
    public ModelAnswer send(AiServiceEndpoint endpoint, ChatRequest request) {
        URI url =
                URI.create(AnthropicMessagesClient.trimSlash(endpoint.baseUrl().toString()) + "/chat/completions");
        AiServiceHttp.Answer answer = http.postJson(
                url,
                Map.of("Authorization", "Bearer " + endpoint.apiKey()),
                json.writeValueAsBytes(body(endpoint, request)));
        if (answer.status() / 100 != 2) {
            throw AiServiceErrors.of(answer.status(), answer.body(), json);
        }
        return parse(answer);
    }

    /** OpenRouter lists every model it routes to; this keeps the ones that take tools, as the assistant needs. */
    static final String OPENROUTER_HOST = "openrouter.ai";

    static final String TOOLS_ONLY = "supported_parameters=tools";

    /**
     * {@code GET /models} under the API root, one page: OpenAI and the compatible services answer
     * the whole list at once. {@code created} is in seconds; {@code name} is OpenRouter's display name.
     */
    @Override
    public List<ListedModel> listModels(AiServiceEndpoint endpoint) {
        URI url =
                URI.create(AnthropicMessagesClient.trimSlash(endpoint.baseUrl().toString()) + "/models"
                        + (isOpenRouter(endpoint.baseUrl()) ? "?" + TOOLS_ONLY : ""));
        JsonNode root = ModelListing.body(
                http.getJson(url, Map.of("Authorization", "Bearer " + endpoint.apiKey()), ModelListing.DEADLINE), json);
        List<ListedModel> models = new ArrayList<>();
        for (JsonNode model : root.path("data")) {
            String id = model.path("id").asString("");
            if (!id.isBlank() && models.size() < ModelListing.MAX_MODELS) {
                long created = model.path("created").asLong(0);
                String name = model.path("name").asString("");
                models.add(ListedModel.listed(
                        id, name.isBlank() ? null : name, created > 0 ? Instant.ofEpochSecond(created) : null));
            }
        }
        return models;
    }

    private static boolean isOpenRouter(URI baseUrl) {
        String host = baseUrl.getHost();
        return host != null
                && (host.equalsIgnoreCase(OPENROUTER_HOST)
                        || host.toLowerCase(Locale.ROOT).endsWith("." + OPENROUTER_HOST));
    }

    ObjectNode body(AiServiceEndpoint endpoint, ChatRequest request) {
        ObjectNode body = json.createObjectNode();
        body.put("model", endpoint.model());
        // OpenAI's newer models refuse max_tokens; compatible services mostly know only it.
        body.put(endpoint.kind() == AiServiceKind.OPENAI ? "max_completion_tokens" : "max_tokens", request.maxTokens());
        ArrayNode messages = body.putArray("messages");
        if (request.system() != null && !request.system().isBlank()) {
            messages.addObject().put("role", "system").put("content", request.system());
        }
        for (ChatTurn turn : request.turns()) {
            switch (turn) {
                case ChatTurn.UserText text ->
                    messages.addObject().put("role", "user").put("content", text.text());
                case ChatTurn.ModelReply reply -> {
                    ObjectNode message = messages.addObject().put("role", "assistant");
                    if (reply.text() == null || reply.text().isEmpty()) {
                        message.putNull("content");
                    } else {
                        message.put("content", reply.text());
                    }
                    if (!reply.toolCalls().isEmpty()) {
                        ArrayNode calls = message.putArray("tool_calls");
                        for (ToolCall call : reply.toolCalls()) {
                            ObjectNode entry = calls.addObject();
                            entry.put("id", call.id());
                            entry.put("type", "function");
                            entry.putObject("function")
                                    .put("name", call.name())
                                    .put(
                                            "arguments",
                                            call.arguments().isString()
                                                    ? call.arguments().asString()
                                                    : json.writeValueAsString(call.arguments()));
                        }
                    }
                }
                case ChatTurn.ToolOutcome outcome ->
                    messages.addObject()
                            .put("role", "tool")
                            .put("tool_call_id", outcome.toolCallId())
                            .put("content", outcome.refused() ? "Refused: " + outcome.content() : outcome.content());
            }
        }
        if (!request.tools().isEmpty()) {
            ArrayNode tools = body.putArray("tools");
            for (ToolSpec tool : request.tools()) {
                tools.addObject()
                        .put("type", "function")
                        .putObject("function")
                        .put("name", tool.name())
                        .put("description", tool.description())
                        .set("parameters", tool.inputSchema());
            }
        }
        return body;
    }

    private ModelAnswer parse(AiServiceHttp.Answer answer) {
        JsonNode root;
        try {
            root = json.readTree(answer.body());
        } catch (RuntimeException notJson) {
            root = json.createObjectNode();
        }
        JsonNode choice = root.path("choices").path(0);
        if (choice.isMissingNode()) {
            // Some compatible services answer 200 with an error body.
            throw new AiServiceException(
                    AiServiceErrorCode.AiServiceRefused,
                    answer.status(),
                    AiServiceErrors.messageOf(answer.body(), json));
        }
        JsonNode message = choice.path("message");
        List<ToolCall> calls = new ArrayList<>();
        for (JsonNode call : message.path("tool_calls")) {
            calls.add(new ToolCall(
                    call.path("id").asString(""),
                    call.path("function").path("name").asString(""),
                    arguments(call.path("function").path("arguments").asString(""))));
        }
        return new ModelAnswer(
                message.path("content").asString(""),
                calls,
                root.path("model").asString(""),
                "length".equals(choice.path("finish_reason").asString("")),
                TokenUsage.of(root.path("usage"), "prompt_tokens", "completion_tokens"));
    }

    /** Parsed when the model wrote valid JSON; else kept as text, which every tool then refuses. */
    private JsonNode arguments(String raw) {
        if (raw.isBlank()) {
            return json.createObjectNode();
        }
        try {
            return json.readTree(raw);
        } catch (RuntimeException invalid) {
            return StringNode.valueOf(raw);
        }
    }
}
