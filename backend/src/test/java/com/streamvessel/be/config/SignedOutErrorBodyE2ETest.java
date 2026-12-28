package com.streamvessel.be.config;

import static io.restassured.RestAssured.given;
import static org.hamcrest.Matchers.emptyString;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.notNullValue;
import static org.hamcrest.Matchers.nullValue;

import com.streamvessel.be.integration.AbstractS3E2ETest;
import io.restassured.response.ValidatableResponse;
import org.junit.jupiter.api.Test;

/**
 * What the docs/openapi specs promise about signing in: a signed-out session and a refused CSRF
 * token answer Boot's error page (DefaultErrorResponse); a bad client token answers a bare 401,
 * because ClientTokenSecurityConfig sets the status rather than dispatching to /error.
 */
class SignedOutErrorBodyE2ETest extends AbstractS3E2ETest {

    @Test
    void aSignedOutSessionGetsBootsErrorPage() {
        errorPage(given().accept("application/json").get("/api/s3/shares").then(), 401);
    }

    @Test
    void aBadClientTokenGetsABare401() {
        given().accept("application/json")
                .header("Authorization", "Bearer svcs_not-a-token")
                .get("/api/s3/shares")
                .then()
                .statusCode(401)
                .body(emptyString());
    }

    @Test
    void aWriteWithoutACsrfTokenGetsBootsErrorPage() {
        errorPage(
                given().accept("application/json")
                        .contentType("application/json")
                        .body("{}")
                        .post("/api/s3/shares")
                        .then(),
                403);
    }

    private static void errorPage(ValidatableResponse response, int status) {
        response.statusCode(status)
                .body("status", equalTo(status))
                .body("error", notNullValue())
                .body("path", equalTo("/be/api/s3/shares"))
                .body("timestamp", notNullValue())
                .body("message", nullValue());
    }
}
