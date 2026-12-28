package com.streamvessel.be.config;

import static io.restassured.RestAssured.given;

import com.streamvessel.be.integration.AbstractS3E2ETest;
import org.junit.jupiter.api.Test;

/**
 * Pins the framework behaviour the MCP chain relies on: Spring Security denies a request that
 * no matcher claims, so an unmapped path is 401 rather than a 404 fallthrough. Adding
 * anyRequest().authenticated() would not change the anonymous case and would turn the
 * authenticated case into a 404 — see the note on Task 5 in the plan.
 */
class SecurityChainOrderE2ETest extends AbstractS3E2ETest {

    @Test
    void anUnmappedPathIsDeniedRatherThanFallingThroughTo404() {
        given().when().get("/some-unmapped-path").then().statusCode(401);
    }
}
