package com.streamvessel.be.assistant.aiservice;

import com.streamvessel.be.assistant.aiservice.dto.ListedModel;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import java.util.List;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * Picks the wire format for an AI service's kind, and logs each call's time and tokens, so the
 * limits in {@link AiServiceProperties} can be checked against real use.
 */
@Slf4j
@Component
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
@RequiredArgsConstructor
public class AiServiceClients {

    private final AnthropicMessagesClient anthropic;
    private final OpenAiChatCompletionsClient openAi;

    public ModelAnswer send(AiServiceEndpoint endpoint, ChatRequest request) {
        AiServiceClient client = clientFor(endpoint);
        long started = System.nanoTime();
        try {
            ModelAnswer answer = client.send(endpoint, request);
            log.info(
                    "AI service call answered (kind={}, model={}, answeredModel={}, ms={}, inputTokens={},"
                            + " outputTokens={}, maxTokens={}, cutShort={}, toolCalls={})",
                    endpoint.kind(),
                    oneLine(endpoint.model()),
                    oneLine(answer.model()),
                    elapsedMs(started),
                    answer.usage().inputTokens(),
                    answer.usage().outputTokens(),
                    request.maxTokens(),
                    answer.truncated(),
                    answer.toolCalls().size());
            return answer;
        } catch (AiServiceException e) {
            log.info(
                    "AI service call failed (kind={}, model={}, ms={}, maxTokens={}, code={}, status={})",
                    endpoint.kind(),
                    oneLine(endpoint.model()),
                    elapsedMs(started),
                    request.maxTokens(),
                    e.code(),
                    e.status());
            throw e;
        }
    }

    /** A model name the user or the service wrote, kept to one log line. */
    static String oneLine(String text) {
        return text == null ? null : text.replaceAll("\\p{Cntrl}", "?");
    }

    private static long elapsedMs(long started) {
        return (System.nanoTime() - started) / 1_000_000;
    }

    public List<ListedModel> listModels(AiServiceEndpoint endpoint) {
        return clientFor(endpoint).listModels(endpoint);
    }

    private AiServiceClient clientFor(AiServiceEndpoint endpoint) {
        return endpoint.kind() == AiServiceKind.ANTHROPIC ? anthropic : openAi;
    }
}
