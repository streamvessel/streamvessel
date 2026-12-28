package com.streamvessel.be.assistant.aiservice;

import com.streamvessel.be.assistant.aiservice.dto.ListedModel;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/** Anthropic Messages ({@code POST /v1/messages}). */
@Component
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
public class AnthropicMessagesClient implements AiServiceClient {

    static final String API_VERSION = "2023-06-01";

    private final AiServiceHttp http;
    private final JsonMapper json = JsonMapper.builder().build();

    public AnthropicMessagesClient(AiServiceHttp http) {
        this.http = http;
    }

    @Override
    public ModelAnswer send(AiServiceEndpoint endpoint, ChatRequest request) {
        URI url = URI.create(trimSlash(endpoint.baseUrl().toString()) + "/v1/messages");
        AiServiceHttp.Answer answer =
                http.postJson(url, headers(endpoint), json.writeValueAsBytes(body(endpoint, request)));
        if (answer.status() / 100 != 2) {
            throw AiServiceErrors.of(answer.status(), answer.body(), json);
        }
        return parse(answer);
    }

    /** {@code GET /v1/models}, page by page while it says there is more. */
    @Override
    public List<ListedModel> listModels(AiServiceEndpoint endpoint) {
        String base = trimSlash(endpoint.baseUrl().toString()) + "/v1/models?limit=" + ModelListing.MAX_MODELS;
        List<ListedModel> models = new ArrayList<>();
        String after = null;
        for (int page = 0; page < ModelListing.MAX_PAGES && models.size() < ModelListing.MAX_MODELS; page++) {
            URI url = URI.create(
                    after == null ? base : base + "&after_id=" + URLEncoder.encode(after, StandardCharsets.UTF_8));
            JsonNode root = ModelListing.body(http.getJson(url, headers(endpoint), ModelListing.DEADLINE), json);
            for (JsonNode model : root.path("data")) {
                String id = model.path("id").asString("");
                if (!id.isBlank() && models.size() < ModelListing.MAX_MODELS) {
                    models.add(ListedModel.listed(
                            id,
                            model.path("display_name").asString(null),
                            instant(model.path("created_at").asString(null))));
                }
            }
            after = root.path("last_id").asString(null);
            if (!root.path("has_more").asBoolean(false) || after == null || after.isBlank()) {
                break;
            }
        }
        return models;
    }

    private static Map<String, String> headers(AiServiceEndpoint endpoint) {
        return Map.of("x-api-key", endpoint.apiKey(), "anthropic-version", API_VERSION);
    }

    private static Instant instant(String text) {
        if (text == null || text.isBlank()) {
            return null;
        }
        try {
            return Instant.parse(text);
        } catch (DateTimeParseException unreadable) {
            return null;
        }
    }

    ObjectNode body(AiServiceEndpoint endpoint, ChatRequest request) {
        ObjectNode body = json.createObjectNode();
        body.put("model", endpoint.model());
        body.put("max_tokens", request.maxTokens());
        if (request.system() != null && !request.system().isBlank()) {
            body.put("system", request.system());
        }
        body.set("messages", messages(request.turns()));
        if (!request.tools().isEmpty()) {
            ArrayNode tools = body.putArray("tools");
            for (ToolSpec tool : request.tools()) {
                ObjectNode entry = tools.addObject();
                entry.put("name", tool.name());
                entry.put("description", tool.description());
                entry.set("input_schema", tool.inputSchema());
            }
        }
        return body;
    }

    /**
     * One message per run of same-role turns: tool results go back as the user's, and the API wants
     * roles to alternate. Empty text is left out, because the API refuses an empty text block.
     */
    private ArrayNode messages(List<ChatTurn> turns) {
        ArrayNode messages = json.createArrayNode();
        String previousRole = null;
        ArrayNode content = null;
        for (ChatTurn turn : turns) {
            String role = turn instanceof ChatTurn.ModelReply ? "assistant" : "user";
            if (!role.equals(previousRole)) {
                ObjectNode message = messages.addObject();
                message.put("role", role);
                content = message.putArray("content");
                previousRole = role;
            }
            switch (turn) {
                case ChatTurn.UserText text -> addText(content, text.text());
                case ChatTurn.ModelReply reply -> {
                    addText(content, reply.text());
                    for (ToolCall call : reply.toolCalls()) {
                        ObjectNode block = content.addObject();
                        block.put("type", "tool_use");
                        block.put("id", call.id());
                        block.put("name", call.name());
                        block.set("input", call.arguments().isObject() ? call.arguments() : json.createObjectNode());
                    }
                }
                case ChatTurn.ToolOutcome outcome -> {
                    ObjectNode block = content.addObject();
                    block.put("type", "tool_result");
                    block.put("tool_use_id", outcome.toolCallId());
                    block.put("content", outcome.content());
                    if (outcome.refused()) {
                        block.put("is_error", true);
                    }
                }
            }
        }
        return messages;
    }

    private static void addText(ArrayNode content, String text) {
        if (text != null && !text.isBlank()) {
            content.addObject().put("type", "text").put("text", text);
        }
    }

    private ModelAnswer parse(AiServiceHttp.Answer answer) {
        JsonNode root = readAnswer(answer);
        StringBuilder text = new StringBuilder();
        List<ToolCall> calls = new ArrayList<>();
        for (JsonNode block : root.path("content")) {
            switch (block.path("type").asString("")) {
                case "text" -> text.append(block.path("text").asString(""));
                case "tool_use" ->
                    calls.add(new ToolCall(
                            block.path("id").asString(""), block.path("name").asString(""), block.path("input")));
                default -> {
                    // Thinking and other blocks are dropped: docs/design-notes/assistant.md says why.
                }
            }
        }
        return new ModelAnswer(
                text.toString(),
                calls,
                root.path("model").asString(""),
                "max_tokens".equals(root.path("stop_reason").asString("")),
                TokenUsage.of(root.path("usage"), "input_tokens", "output_tokens"));
    }

    private JsonNode readAnswer(AiServiceHttp.Answer answer) {
        try {
            JsonNode root = json.readTree(answer.body());
            if (root.has("content")) {
                return root;
            }
        } catch (RuntimeException notJson) {
            // Answered below.
        }
        throw new AiServiceException(
                AiServiceErrorCode.AiServiceRefused,
                answer.status(),
                "The AI service answered in a form this client does not read: "
                        + AiServiceErrors.messageOf(answer.body(), json));
    }

    static String trimSlash(String url) {
        return url.endsWith("/") ? url.substring(0, url.length() - 1) : url;
    }
}
