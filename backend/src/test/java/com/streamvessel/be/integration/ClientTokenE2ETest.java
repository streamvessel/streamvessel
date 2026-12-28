package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.is;
import static org.hamcrest.Matchers.notNullValue;
import static org.hamcrest.Matchers.startsWith;

import io.restassured.http.ContentType;
import io.restassured.response.Response;
import io.restassured.specification.RequestSpecification;
import org.junit.jupiter.api.Test;

/**
 * The unit tier runs without server.servlet.context-path, so it cannot distinguish a matcher that
 * works in production from one that never fires there. This runs against the real /be prefix.
 */
class ClientTokenE2ETest extends AbstractS3E2ETest {

    private static final String CONNECTION_JSON = """
            {
              "accessKey": "AKIAEXAMPLE",
              "secretKey": "super-secret-key-value",
              "serviceEndpoint": "https://s3.example.com",
              "connectionName": "from-the-extension",
              "corsAllowed": false
            }
            """;

    @Test
    void completingARealOtpExchangeIssuesABearerTokenThatPlantsNoSession() {
        String email = "otp-bearer@example.com";
        requestOtp(email);

        Response response = verifyOtp(email, capturingEmailSender.lastCode());

        response.then()
                .statusCode(200)
                .body("token", startsWith("svcs_"))
                .body("expiresAt", notNullValue())
                .body("user.email", is(email));
        // The whole reason ClientTokenController exists rather than reusing
        // AuthController.establishSession: a bearer sign-in must plant no session.
        assertThat(response.getCookie("JSESSIONID")).isNull();

        String token = response.jsonPath().getString("token");
        given().header("Authorization", "Bearer " + token)
                .when()
                .get("/auth")
                .then()
                .statusCode(200)
                .body("status", is(true));
    }

    /**
     * Reads and writes over {@code /api/**}, not just {@code /auth}. This is also the only tier
     * that catches the principal being a user id rather than an address: every route here goes
     * through {@code AuthService.getUser()}, which the two original routes never did.
     */
    @Test
    void aBearerTokenReachesTheAccountApiAndThenRevokesItself() {
        String token = obtainToken("bearer@example.com");

        Response getAuthResponse = asBearer(token).when().get("/auth");
        getAuthResponse.then().statusCode(200).body("status", is(true));
        assertThat(getAuthResponse.getCookie("JSESSIONID")).isNull();

        asBearer(token).when().get("/api/s3/connections").then().statusCode(200).body("size()", is(0));

        // No CSRF token anywhere in this test: the bearer chain disables it, which is what makes
        // a write reachable from a client that has no route to one.
        String connectionId = asBearer(token)
                .contentType(ContentType.JSON)
                .body(CONNECTION_JSON)
                .when()
                .post("/api/s3/connections")
                .then()
                .statusCode(200)
                .extract()
                .jsonPath()
                .getString("connection.connectionId");

        asBearer(token)
                .when()
                .get("/api/s3/connections/" + connectionId)
                .then()
                .statusCode(200)
                .body("connectionName", is("from-the-extension"));

        Response deleteResponse = asBearer(token).when().delete("/auth/token");
        deleteResponse.then().statusCode(204);
        assertThat(deleteResponse.getCookie("JSESSIONID")).isNull();

        // Revoked: the same token no longer authenticates.
        asBearer(token).when().get("/auth").then().statusCode(401);
        asBearer(token).when().get("/api/s3/connections").then().statusCode(401);
    }

    /**
     * The chain selects on the header being present, so a client holding a dead token must still
     * reach the routes that mint a new one. Were they inside the chain's matcher,
     * {@code anyRequest().authenticated()} would 401 the replacement before the controller ran and
     * the client could never sign in again.
     */
    @Test
    void aRevokedBearerDoesNotBlockSigningInAgain() {
        String email = "stale@example.com";
        String token = obtainToken(email);
        asBearer(token).when().delete("/auth/token").then().statusCode(204);

        asBearer(token)
                .contentType(ContentType.JSON)
                .body("{\"email\":\"" + email + "\"}")
                .when()
                .post("/auth/token/otp/request")
                .then()
                .statusCode(202);
    }

    @Test
    void anInvalidBearerDoesNotFallBackToAnonymous() {
        given().header("Authorization", "Bearer svcs_not-a-real-token")
                .when()
                .get("/auth")
                .then()
                .statusCode(401);
    }

    private static RequestSpecification asBearer(String token) {
        return given().header("Authorization", "Bearer " + token);
    }

    /** Real OTP round trip, so scope tests exercise the same mint path production traffic takes. */
    private String obtainToken(String email) {
        requestOtp(email);
        return verifyOtp(email, capturingEmailSender.lastCode()).jsonPath().getString("token");
    }

    private void requestOtp(String email) {
        given().contentType(ContentType.JSON)
                .body("{\"email\":\"" + email + "\"}")
                .when()
                .post("/auth/token/otp/request")
                .then()
                .statusCode(202);
    }

    private Response verifyOtp(String email, String code) {
        return given().contentType(ContentType.JSON)
                .body("{\"email\":\"" + email + "\",\"code\":\"" + code + "\"}")
                .when()
                .post("/auth/token/otp");
    }
}
