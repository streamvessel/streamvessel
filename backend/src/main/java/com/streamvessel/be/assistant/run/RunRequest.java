package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.aiservice.AiServiceEndpoint;
import com.streamvessel.be.assistant.aiservice.RunAiService;
import com.streamvessel.be.assistant.tool.AssistantCaller;
import com.streamvessel.be.repository.entity.User;

/**
 * One run, resolved on the request thread: who, with which AI service, on what view. {@code caller}
 * holds everything the user reaches; each tool call runs with a caller limited from it.
 *
 * @param azure the connection on screen is Azure Blob Storage, not S3
 */
record RunRequest(User user, AssistantCaller caller, RunAiService aiService, RunAgentInput input, boolean azure) {

    AiServiceEndpoint endpoint() {
        return aiService.endpoint();
    }

    RunAgentInput.ExplorerView view() {
        return input.forwardedProps() == null ? null : input.forwardedProps().explorer();
    }
}
