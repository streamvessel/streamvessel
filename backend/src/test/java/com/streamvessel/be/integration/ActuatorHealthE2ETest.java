package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.hamcrest.Matchers.anyOf;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.is;

import io.restassured.specification.RequestSpecification;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.ActiveProfiles;

/**
 * Actuator runs on a separate, internal-only management port. The public app port
 * must NOT serve {@code /actuator/*} at all; the platform probes the management port internally, where
 * {@code /actuator/health} is anonymous + UP and the liveness group is reachable.
 *
 * Extends {@link AbstractPostgresIT} directly (no S3/MiniStack/login needed). The {@code e2e}
 * profile puts the management port on a random port ({@code management.server.port=0}) and sets
 * {@code show-details=always} (prod: {@code never}) so the test can assert the {@code db} component.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles({"flyway-it", "e2e"})
class ActuatorHealthE2ETest extends AbstractPostgresIT {

    /** Public app port (carries the /be context path). */
    @LocalServerPort
    private int appPort;

    /** Internal management port serving actuator (no /be prefix, base path /actuator). */
    @Value("${local.management.port}")
    private int managementPort;

    /** Request against the public app port, under the /be context path. */
    private RequestSpecification publicApp() {
        return given().port(appPort).basePath("/be");
    }

    /** Request against the internal management port (actuator has no /be prefix there). */
    private RequestSpecification management() {
        return given().port(managementPort).basePath("");
    }

    @Test
    void publicAppPort_doesNotServeActuator() {
        // The whole point: actuator is off the public surface. Not 200 on the app port.
        publicApp().when().get("/actuator/health").then().statusCode(anyOf(is(401), is(404)));
        publicApp().when().get("/actuator/env").then().statusCode(anyOf(is(401), is(404)));
    }

    @Test
    void managementPort_servesHealth_anonymously_withDbUp() {
        // The platform's probe is anonymous; the security chain governs this port too, so the
        // EndpointRequest permit must let it through. db proves the aggregate reflects the DB.
        management()
                .when()
                .get("/actuator/health")
                .then()
                .statusCode(200)
                .body("status", equalTo("UP"))
                .body("components.db.status", equalTo("UP"));
    }

    @Test
    void managementPort_servesLiveness() {
        // DB-independent liveness group for the platform's liveness check.
        management()
                .when()
                .get("/actuator/health/liveness")
                .then()
                .statusCode(200)
                .body("status", equalTo("UP"));
    }

    @Test
    void managementPort_doesNotExposeSensitiveEndpoints() {
        // Only health and metrics are exposed (exposure.include) even on the internal port; see
        // ActuatorMetricsE2ETest#managementPort_doesNotWidenBeyondHealthAndMetrics for the rest.
        management().when().get("/actuator/env").then().statusCode(anyOf(is(401), is(404)));
    }
}
