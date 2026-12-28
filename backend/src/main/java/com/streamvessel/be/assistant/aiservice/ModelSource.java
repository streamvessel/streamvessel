package com.streamvessel.be.assistant.aiservice;

import com.streamvessel.be.assistant.aiservice.dto.ModelList;
import com.streamvessel.be.assistant.aiservice.dto.ModelListRequest;

/**
 * Answers which models the AI services form offers. Today the one source asks the AI service with
 * the user's key ({@link AiServiceModelSource}). A deployment that chooses the models itself adds a
 * source of its own here; the route and its answer stay as they are.
 */
public interface ModelSource {

    ModelList list(Long userId, ModelListRequest request);
}
