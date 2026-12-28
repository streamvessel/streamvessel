package com.streamvessel.be.config;

import org.springframework.boot.autoconfigure.AutoConfigurationImportFilter;
import org.springframework.boot.autoconfigure.AutoConfigurationMetadata;
import org.springframework.boot.session.jdbc.autoconfigure.JdbcSessionAutoConfiguration;
import org.springframework.context.EnvironmentAware;
import org.springframework.core.env.Environment;

/**
 * Leaves Spring Session JDBC out unless {@code app.session.jdbc.enabled} is set
 * ({@code APP_SESSION_JDBC_ENABLED}), so by default sessions stay in Tomcat's memory. Boot has no
 * property that turns that auto-configuration off; it applies whenever the jar and a DataSource are
 * present. See docs/configuration.md, HTTP sessions.
 */
public class JdbcSessionSwitch implements AutoConfigurationImportFilter, EnvironmentAware {

    static final String ENABLED = "app.session.jdbc.enabled";

    private static final String JDBC_SESSIONS = JdbcSessionAutoConfiguration.class.getName();

    private Environment environment;

    @Override
    public void setEnvironment(Environment environment) {
        this.environment = environment;
    }

    @Override
    public boolean[] match(String[] autoConfigurationClasses, AutoConfigurationMetadata metadata) {
        boolean enabled = environment.getProperty(ENABLED, Boolean.class, false);
        boolean[] matches = new boolean[autoConfigurationClasses.length];
        for (int i = 0; i < autoConfigurationClasses.length; i++) {
            matches[i] = enabled || !JDBC_SESSIONS.equals(autoConfigurationClasses[i]);
        }
        return matches;
    }
}
