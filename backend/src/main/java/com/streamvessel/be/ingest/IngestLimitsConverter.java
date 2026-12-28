package com.streamvessel.be.ingest;

import jakarta.persistence.AttributeConverter;
import jakarta.persistence.Converter;
import tools.jackson.databind.json.JsonMapper;

@Converter
public class IngestLimitsConverter implements AttributeConverter<IngestLimits, String> {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    @Override
    public String convertToDatabaseColumn(IngestLimits limits) {
        return limits == null ? null : JSON.writeValueAsString(limits);
    }

    @Override
    public IngestLimits convertToEntityAttribute(String column) {
        return column == null || column.isBlank() ? null : JSON.readValue(column, IngestLimits.class);
    }
}
