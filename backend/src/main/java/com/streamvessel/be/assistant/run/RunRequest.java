package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.aiservice.AiServiceEndpoint;
import com.streamvessel.be.assistant.tool.AssistantCaller;
import com.streamvessel.be.repository.entity.User;

/**
 * One run, resolved on the request thread: who, with which AI service, on what view.
 *
 * @param azure the connection on screen is Azure Blob Storage, not S3
 */
record RunRequest(User user, AssistantCaller caller, AiServiceEndpoint endpoint, RunAgentInput input, boolean azure) {

    RunAgentInput.ExplorerView view() {
        return input.forwardedProps() == null ? null : input.forwardedProps().explorer();
    }
}
