package com.streamvessel.be.repository.entity;

import jakarta.persistence.AttributeConverter;
import jakarta.persistence.Converter;

/**
 * Persists a {@link Connector} as its lowercase wire name. {@code EnumType.STRING} would write the
 * constant name instead, which is neither the migration's default nor the value the API carries.
 */
@Converter
public class ConnectorConverter implements AttributeConverter<Connector, String> {

    @Override
    public String convertToDatabaseColumn(Connector connector) {
        return Connector.orDefault(connector).wireName();
    }

    @Override
    public Connector convertToEntityAttribute(String wireName) {
        return Connector.fromWireName(wireName);
    }
}
