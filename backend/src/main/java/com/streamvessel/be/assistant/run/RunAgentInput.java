package com.streamvessel.be.assistant.run;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import java.util.List;
import java.util.UUID;
import tools.jackson.databind.JsonNode;

/**
 * AG-UI's {@code RunAgentInput}, with what this agent reads: the thread and run ids, the last
 * message, and {@code forwardedProps}. Everything else is ignored: tools, context, state, and keys a
 * client adds, such as CopilotKit's {@code __copilotkitRequestId} in {@code forwardedProps}.
 */
@JsonIgnoreProperties(ignoreUnknown = true)
public record RunAgentInput(String threadId, String runId, List<JsonNode> messages, ForwardedProps forwardedProps) {

    /** What the web app passes through: the AI service to use, and what the explorer shows. */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record ForwardedProps(UUID aiServiceId, ExplorerView explorer) {}

    /** The connection, bucket and folder on screen, and the selected keys. */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record ExplorerView(UUID connectionId, String bucket, String prefix, List<String> selectedKeys) {

        public ExplorerView {
            prefix = prefix == null ? "" : prefix;
            selectedKeys = selectedKeys == null ? List.of() : List.copyOf(selectedKeys);
        }
    }
}
