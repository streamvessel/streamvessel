package com.streamvessel.be.integration;

import static io.restassured.RestAssured.given;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.not;

import io.restassured.specification.RequestSpecification;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/**
 * With {@code app.web-app.dir} set, the app port serves the web app at its root and the API under
 * {@code /be} as before. The management port never serves the web app.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles({"flyway-it", "e2e"})
class WebAppE2ETest extends AbstractPostgresIT {

    private static final String INDEX = "<!doctype html><title>web app</title>";
    private static final String VIEWER = "<!doctype html><title>viewer</title>";
    private static final Path WEB_APP = webApp();

    @LocalServerPort
    private int appPort;

    @Value("${local.management.port}")
    private int managementPort;

    /** Other e2e classes set RestAssured's static base path to /be, so each request names its own. */
    private RequestSpecification app() {
        return given().port(appPort).basePath("");
    }

    private RequestSpecification management() {
        return given().port(managementPort).basePath("");
    }

    @DynamicPropertySource
    static void webAppDir(DynamicPropertyRegistry registry) {
        registry.add("app.web-app.dir", WEB_APP::toString);
    }

    private static Path webApp() {
        try {
            Path dir = Files.createTempDirectory("web-app");
            Files.writeString(dir.resolve("index.html"), INDEX);
            Files.createDirectories(dir.resolve("media"));
            Files.writeString(dir.resolve("main-ABC123.js"), "console.log('app')");
            Files.writeString(dir.resolve("media/logo.svg"), "<svg/>");
            Files.createDirectories(dir.resolve("assets/pdf-viewer"));
            Files.writeString(dir.resolve("assets/pdf-viewer/viewer.html"), VIEWER);
            return dir;
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    @Test
    void rootServesIndex() {
        app().when()
                .get("/")
                .then()
                .statusCode(200)
                .contentType(containsString("text/html"))
                .header("Cache-Control", "no-cache")
                .header("X-Content-Type-Options", "nosniff")
                .body(equalTo(INDEX));
    }

    @Test
    void filesAreServedAsTheyAre() {
        app().when()
                .get("/main-ABC123.js")
                .then()
                .statusCode(200)
                .contentType(containsString("javascript"))
                .body(equalTo("console.log('app')"));
        app().when().get("/media/logo.svg").then().statusCode(200).contentType(containsString("image/svg+xml"));
    }

    /** The viewers show these pages in an iframe; another site must not frame any of the app. */
    @Test
    void onlyTheAppItselfMayFrameItsPages() {
        app().when()
                .get("/assets/pdf-viewer/viewer.html")
                .then()
                .statusCode(200)
                .header("X-Frame-Options", "SAMEORIGIN")
                .body(equalTo(VIEWER));
        for (String path : new String[] {"/", "/sv/explorer/42"}) {
            app().when().get(path).then().statusCode(200).header("X-Frame-Options", "SAMEORIGIN");
        }
    }

    @Test
    void appRoutesServeIndex() {
        app().when()
                .get("/after-login")
                .then()
                .statusCode(200)
                .header("Cache-Control", "no-cache")
                .body(equalTo(INDEX));
        app().when().get("/sv/explorer/42").then().statusCode(200).body(equalTo(INDEX));
    }

    @Test
    void missingFilesAndDiscoveryPathsAreNotFound() {
        app().when().get("/missing-XYZ.js").then().statusCode(404);
        app().when()
                .get("/.well-known/oauth-authorization-server/be")
                .then()
                .statusCode(404)
                .body(not(containsString(INDEX)));
    }

    @Test
    void apiStaysUnderItsContextPath() {
        app().when().get("/be/api/s3/connections").then().statusCode(401).body(not(containsString(INDEX)));
    }

    @Test
    void managementPortDoesNotServeTheWebApp() {
        for (String path : new String[] {"/", "/index.html", "/after-login"}) {
            management().when().get(path).then().statusCode(not(equalTo(200))).body(not(containsString(INDEX)));
        }
    }
}
