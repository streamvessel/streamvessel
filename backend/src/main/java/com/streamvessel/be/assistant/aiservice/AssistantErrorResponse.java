package com.streamvessel.be.assistant.aiservice;

import com.streamvessel.be.assistant.aiservice.dto.AiServiceAnswer;
import com.streamvessel.be.controller.dto.error.CodedErrorResponse;
import lombok.Getter;
import lombok.Setter;

/** An assistant route's refusal: the usual coded error, and what the AI service said when it answered. */
@Getter
@Setter
public class AssistantErrorResponse extends CodedErrorResponse {
    private AiServiceAnswer aiService;
}
