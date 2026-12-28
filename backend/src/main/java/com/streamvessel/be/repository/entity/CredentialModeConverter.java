package com.streamvessel.be.repository.entity;

import jakarta.persistence.AttributeConverter;
import jakarta.persistence.Converter;

/** Persists a {@link CredentialMode} as its lowercase wire name, the value V050's CHECK allows. */
@Converter
public class CredentialModeConverter implements AttributeConverter<CredentialMode, String> {

    @Override
    public String convertToDatabaseColumn(CredentialMode mode) {
        return mode.wireName();
    }

    @Override
    public CredentialMode convertToEntityAttribute(String wireName) {
        return CredentialMode.fromWireName(wireName);
    }
}
