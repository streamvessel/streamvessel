package com.streamvessel.be.assistant.aiservice;

import com.streamvessel.be.assistant.aiservice.dto.ListedModel;
import java.util.List;

/** One wire format. The run loop sees only this, so the formats stay inside this package. */
public interface AiServiceClient {

    /** Sends one call and answers the model's reply; a failure is an {@link AiServiceException}. */
    ModelAnswer send(AiServiceEndpoint endpoint, ChatRequest request);

    /**
     * The models the key may use, at most {@link ModelListing#MAX_MODELS}. A service with no list, or
     * one that is not JSON, is {@link AiServiceErrorCode#ModelListUnavailable}.
     */
    List<ListedModel> listModels(AiServiceEndpoint endpoint);
}
