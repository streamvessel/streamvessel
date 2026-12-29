package com.streamvessel.be.controller;

import static org.assertj.core.api.Assertions.assertThat;

import jakarta.servlet.DispatcherType;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.util.Properties;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.support.PropertiesLoaderUtils;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

/** What {@code MultipartBodyE2ETest} cannot reach over a socket. */
class MultipartBodyFilterTest {

    private static final String SAVE_PATH = "/api/s3/object/content";

    private final MockHttpServletResponse response = new MockHttpServletResponse();
    private final MockFilterChain chain = new MockFilterChain();

    @Test
    void contentTypeInAnotherCase_isStillRefused() throws Exception {
        MockHttpServletRequest request = multipart("/api/s3/connections");
        request.setContentType(" MultiPart/Form-Data; boundary=x");

        new MultipartBodyFilter().doFilter(request, response, chain);

        assertThat(response.getStatus()).isEqualTo(415);
        assertThat(chain.getRequest()).isNull();
    }

    /** {@code %E9} is a Latin-1 e-acute, no character in UTF-8. */
    @ParameterizedTest
    @ValueSource(strings = {"key=%zz", "key=caf%E9.txt"})
    void malformedQueryOnTheSave_isABadRequest(String query) throws Exception {
        MockHttpServletRequest request = multipart(SAVE_PATH);
        request.setQueryString(query);

        new MultipartBodyFilter().doFilter(request, response, chain);

        assertThat(response.getStatus()).isEqualTo(400);
        assertThat(chain.getRequest()).isNull();
    }

    @Test
    void save_readsItsParametersFromTheQueryAlone() throws Exception {
        MockHttpServletRequest request = multipart(SAVE_PATH);
        request.setQueryString("key=a%2Bb+c%C3%BC&key=second&flag");
        request.setParameter("fromTheBody", "x");

        new MultipartBodyFilter().doFilter(request, response, chain);

        HttpServletRequest passedOn = (HttpServletRequest) chain.getRequest();
        assertThat(passedOn.getParameter("key")).isEqualTo("a+b cü");
        assertThat(passedOn.getParameterValues("key")).containsExactly("a+b cü", "second");
        assertThat(passedOn.getParameter("flag")).isEmpty();
        assertThat(passedOn.getParameter("fromTheBody")).isNull();
        assertThat(passedOn.getParameterMap()).containsOnlyKeys("key", "flag");
    }

    @Test
    void aFileOnItsWayToAzure_passesWithItsTypeInTheHeaderAlone() throws Exception {
        MockHttpServletRequest request = multipart("/azure/blob/token");
        request.setMethod("PUT");

        new MultipartBodyFilter().doFilter(request, response, chain);

        HttpServletRequest passedOn = (HttpServletRequest) chain.getRequest();
        assertThat(passedOn.getContentType()).isNull();
        assertThat(passedOn.getHeader("Content-Type")).startsWith("multipart/form-data");
    }

    @Test
    void errorPage_seesNoMultipartBody() throws Exception {
        MockHttpServletRequest request = multipart("/error");
        request.setDispatcherType(DispatcherType.ERROR);

        new MultipartBodyFilter().doFilter(request, response, chain);

        assertThat(chain.getRequest().getContentType()).isNull();
        assertThat(chain.getRequest().getParameterMap()).isEmpty();
    }

    /** Test resources shadow the main properties file, so no other test notices a change there. */
    @Test
    void productionCapsTheSaveAtTwentyMegabytes() throws IOException {
        Properties properties = PropertiesLoaderUtils.loadProperties(
                new FileSystemResource("src/main/resources/application.properties"));

        assertThat(properties.getProperty("spring.servlet.multipart.max-file-size"))
                .isEqualTo("20MB");
        assertThat(properties.getProperty("spring.servlet.multipart.max-request-size"))
                .isEqualTo("21MB");
    }

    private static MockHttpServletRequest multipart(String path) {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", path);
        request.setServletPath(path);
        request.setContentType("multipart/form-data; boundary=x");
        return request;
    }
}
