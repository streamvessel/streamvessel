package com.streamvessel.be.security;

import org.springframework.context.ApplicationContextInitializer;
import org.springframework.context.ConfigurableApplicationContext;

/**
 * Stops a start with a blank {@code app.password} before any bean exists, so before Flyway changes
 * the database. It runs after every {@code EnvironmentPostProcessor}, so after anything that
 * supplies the key. Registered in {@code META-INF/spring.factories}.
 */
public class EncryptionKeyCheck implements ApplicationContextInitializer<ConfigurableApplicationContext> {

    @Override
    public void initialize(ConfigurableApplicationContext context) {
        EncryptorService.requireKey(context.getEnvironment().getProperty("app.password"));
    }
}
