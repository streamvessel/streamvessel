package com.streamvessel.be.integration;

import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.testcontainers.containers.PostgreSQLContainer;

/**
 * Base class for integration tests that need a real PostgreSQL.
 *
 * <p>Holds a single JVM-wide container (Testcontainers "singleton container"
 * pattern): started once on class-load and reaped by Ryuk at JVM exit, so every
 * subclass shares one database instead of each starting its own. {@code @ServiceConnection}
 * wires it into each subclass's Spring context as the datasource.
 *
 * <p>Subclasses run with {@code @ActiveProfiles("flyway-it")}, so Flyway applies
 * V001 to the shared schema on the first context to boot; later contexts validate
 * against it. Tests isolate their own rows via {@code deleteAll()} in setup.
 */
public abstract class AbstractPostgresIT {

    @ServiceConnection
    protected static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    static {
        POSTGRES.start();
    }
}
