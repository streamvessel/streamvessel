package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.hamcrest.Matchers.hasItems;
import static org.hamcrest.Matchers.is;

import io.restassured.specification.RequestSpecification;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.ActiveProfiles;

/**
 * {@code metrics} is readable on the internal-only management port, and absent from the public
 * app port.
 *
 * It is anonymous by design: the internal port is the boundary (see
 * {@code ManagementSecurityConfig}). An assertion on "401 or 403" alone would pass while the
 * endpoint was readable by nobody, hence the assertion on 200 plus real metric names.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles({"flyway-it", "e2e"})
class ActuatorMetricsE2ETest extends AbstractPostgresIT {

    @LocalServerPort
    private int appPort;

    /** Internal management port serving actuator (no /be prefix, base path /actuator). */
    @Value("${local.management.port}")
    private int managementPort;

    private RequestSpecification publicApp() {
        return given().port(appPort).basePath("/be");
    }

    private RequestSpecification management() {
        return given().port(managementPort).basePath("");
    }

    @Test
    void publicAppPort_doesNotServeMetrics() {
        // Same guarantee as health: never reachable on the public port at all. Unmatched
        // requests are denied outright, so this is always 401, never a 404 fallthrough.
        publicApp().when().get("/actuator/metrics").then().statusCode(401);
    }

    @Test
    void managementPort_servesMetrics() {
        // jvm.gc.memory.allocated is registered eagerly in JvmGcMetrics#bindTo; jvm.gc.pause is
        // built lazily inside the async JMX GC-notification listener, so it may not exist yet
        // when this runs (flaky).
        management()
                .when()
                .get("/actuator/metrics")
                .then()
                .statusCode(200)
                .body("names", hasItems("jvm.memory.used", "jvm.gc.memory.allocated"));
    }

    @Test
    void managementPort_servesTheMemoryBreakdownWeCareAbout() {
        // The reason metrics are exposed: heap vs non-heap, to see what a memory change really moves.
        management()
                .when()
                .get("/actuator/metrics/jvm.memory.used")
                .then()
                .statusCode(200)
                .body("name", is("jvm.memory.used"))
                .body("availableTags.find { it.tag == 'area' }.values", hasItems("heap", "nonheap"));
    }

    @Test
    void managementPort_doesNotWidenBeyondHealthAndMetrics() {
        // Widening the permit to include metrics must not widen it any further. None of these
        // are in exposure.include, so they must stay unreadable even anonymously.
        for (String endpoint : new String[] {"env", "beans", "heapdump", "threaddump", "configprops"}) {
            management().when().get("/actuator/" + endpoint).then().statusCode(401);
        }
    }
}
