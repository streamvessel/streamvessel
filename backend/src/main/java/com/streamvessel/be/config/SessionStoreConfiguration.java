package com.streamvessel.be.config;

import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.config.ConfigurableBeanFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnBooleanProperty;
import org.springframework.boot.session.autoconfigure.DefaultCookieSerializerCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.convert.ConversionService;
import org.springframework.core.convert.converter.Converter;
import org.springframework.core.convert.support.GenericConversionService;
import org.springframework.core.serializer.support.DeserializingConverter;
import org.springframework.core.serializer.support.SerializationFailedException;
import org.springframework.core.serializer.support.SerializingConverter;

/**
 * How Spring Session JDBC stores sessions in Postgres, when {@link JdbcSessionSwitch} lets it in. See
 * docs/configuration.md, HTTP sessions.
 */
@Slf4j
@Configuration
@ConditionalOnBooleanProperty(JdbcSessionSwitch.ENABLED)
public class SessionStoreConfiguration {

    /**
     * Spring Session's own serialization, except that an attribute which no longer deserializes,
     * typically after an upgrade changed a stored class, reads as absent. The browser is then simply
     * signed out; left to the default, every request it sends fails with a 500 until the row expires.
     * Spring Session looks this bean up by name.
     */
    @Bean
    ConversionService springSessionConversionService(ConfigurableBeanFactory beanFactory) {
        var deserializer = new DeserializingConverter(beanFactory.getBeanClassLoader());
        var conversionService = new GenericConversionService();
        conversionService.addConverter(Object.class, byte[].class, new SerializingConverter());
        conversionService.addConverter(byte[].class, Object.class, (Converter<byte[], Object>) bytes -> {
            try {
                return deserializer.convert(bytes);
            } catch (SerializationFailedException e) {
                log.warn("Dropping a session attribute that no longer deserializes: {}", e.getMessage());
                return null;
            }
        });
        return conversionService;
    }

    /**
     * The cookie carries the session id as is, as Tomcat's did, so it matches the {@code sessionId}
     * that the OTP sign-in answers. Spring Session would otherwise Base64-encode it.
     */
    @Bean
    DefaultCookieSerializerCustomizer plainSessionIdCookie() {
        return serializer -> serializer.setUseBase64Encoding(false);
    }
}
