package com.streamvessel.be.assistant.aiservice.dto;

import com.streamvessel.be.assistant.aiservice.ModelListSource;
import java.util.List;

/** The models the form may offer, and where the list came from. */
public record ModelList(List<ListedModel> models, ModelListSource source) {}
