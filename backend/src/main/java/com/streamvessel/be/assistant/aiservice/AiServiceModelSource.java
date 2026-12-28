package com.streamvessel.be.assistant.aiservice;

import com.streamvessel.be.assistant.aiservice.dto.ModelList;
import com.streamvessel.be.assistant.aiservice.dto.ModelListRequest;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/** Asks the AI service itself which models the key may use. */
@Component
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
@RequiredArgsConstructor
public class AiServiceModelSource implements ModelSource {

    private final AiServiceService aiServiceService;
    private final AiServiceClients clients;

    @Override
    public ModelList list(Long userId, ModelListRequest request) {
        AiServiceEndpoint endpoint = aiServiceService.listingEndpoint(userId, request);
        return new ModelList(clients.listModels(endpoint), ModelListSource.AI_SERVICE);
    }
}
