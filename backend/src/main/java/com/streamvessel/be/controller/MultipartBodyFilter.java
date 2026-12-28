package com.streamvessel.be.controller;

import com.streamvessel.be.service.storage.azure.AzureRelayLinks;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpFilter;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletRequestWrapper;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.net.URLDecoder;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.core.Ordered;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.util.StringUtils;

/**
 * Keeps a multipart body off the disk until the caller is signed in.
 *
 * Tomcat parses a multipart body, writing it to disk, the first time anything asks the request
 * for a parameter, and Spring Security's own filters ask before they authenticate. So every
 * multipart request is refused here, ahead of them, except a file on its way to Azure, which nothing
 * parses ({@link AzureRelayLinks}), and the one endpoint that takes a file in a form. There
 * the parameters are read from the query string alone, which leaves the body to the controller's
 * multipart support, behind authorization.
 */
public class MultipartBodyFilter extends HttpFilter {

    private static final String SAVE_PATH = S3Controller.BASE + S3Controller.OBJECT_CONTENT;

    /**
     * Ordered ahead of Spring Security and behind {@link SwitchedOffEndpointFilter}, whose 404 a
     * switched-off path keeps. An error dispatch starts again from the container's own request, so it
     * needs the filter too.
     */
    public static FilterRegistrationBean<MultipartBodyFilter> registration() {
        FilterRegistrationBean<MultipartBodyFilter> registration =
                new FilterRegistrationBean<>(new MultipartBodyFilter());
        registration.setDispatcherTypes(DispatcherType.REQUEST, DispatcherType.ERROR);
        registration.setOrder(Ordered.HIGHEST_PRECEDENCE + 1);
        return registration;
    }

    @Override
    protected void doFilter(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws IOException, ServletException {
        if (!isMultipart(request)) {
            chain.doFilter(request, response);
            return;
        }
        if (request.getDispatcherType() == DispatcherType.ERROR) {
            chain.doFilter(new WithoutMultipartBody(request), response);
            return;
        }
        if ("PUT".equals(request.getMethod()) && path(request).startsWith(AzureRelayLinks.PATH)) {
            // The body is one file whose type happens to be multipart (a saved web page), not a form.
            chain.doFilter(new WithoutMultipartBody(request), response);
            return;
        }
        if (!isSave(request)) {
            FilterRefusal.answer(response, HttpServletResponse.SC_UNSUPPORTED_MEDIA_TYPE, "multipart_not_supported");
            return;
        }
        Map<String, String[]> parameters;
        try {
            parameters = queryParameters(request);
        } catch (IllegalArgumentException | CharacterCodingException malformed) {
            FilterRefusal.answer(response, HttpServletResponse.SC_BAD_REQUEST, "malformed_query");
            return;
        }
        chain.doFilter(new WithQueryParametersOnly(request, parameters), response);
    }

    /** As loose as Spring's own test, so nothing it would parse gets past. */
    private static boolean isMultipart(HttpServletRequest request) {
        String contentType = request.getContentType();
        return contentType != null
                && contentType.strip().toLowerCase(Locale.ROOT).startsWith("multipart/");
    }

    private static boolean isSave(HttpServletRequest request) {
        return "POST".equals(request.getMethod()) && SAVE_PATH.equals(path(request));
    }

    private static String path(HttpServletRequest request) {
        String pathInfo = request.getPathInfo();
        return request.getServletPath() + (pathInfo == null ? "" : pathInfo);
    }

    private static Map<String, String[]> queryParameters(HttpServletRequest request) throws CharacterCodingException {
        MultiValueMap<String, String> values = new LinkedMultiValueMap<>();
        for (String pair : StringUtils.tokenizeToStringArray(request.getQueryString(), "&", false, true)) {
            int equals = pair.indexOf('=');
            String name = equals < 0 ? pair : pair.substring(0, equals);
            String value = equals < 0 ? "" : pair.substring(equals + 1);
            values.add(decode(name), decode(value));
        }
        Map<String, String[]> parameters = new LinkedHashMap<>();
        values.forEach((name, all) -> parameters.put(name, all.toArray(String[]::new)));
        return Collections.unmodifiableMap(parameters);
    }

    /**
     * Refuses bytes that are not UTF-8, as the container's parser does. {@link URLDecoder} would replace
     * them, and the file would be saved under another name; as ISO-8859-1 it keeps each byte as it is.
     */
    private static String decode(String text) throws CharacterCodingException {
        byte[] bytes = URLDecoder.decode(text, StandardCharsets.ISO_8859_1).getBytes(StandardCharsets.ISO_8859_1);
        return StandardCharsets.UTF_8
                .newDecoder()
                .decode(ByteBuffer.wrap(bytes))
                .toString();
    }

    /** Answers every parameter call without the container's parser, which would read the body. */
    private static class WithQueryParametersOnly extends HttpServletRequestWrapper {

        private final Map<String, String[]> parameters;

        WithQueryParametersOnly(HttpServletRequest request, Map<String, String[]> parameters) {
            super(request);
            this.parameters = parameters;
        }

        @Override
        public String getParameter(String name) {
            String[] values = parameters.get(name);
            return values == null ? null : values[0];
        }

        @Override
        public String[] getParameterValues(String name) {
            String[] values = parameters.get(name);
            return values == null ? null : values.clone();
        }

        @Override
        public Map<String, String[]> getParameterMap() {
            return parameters;
        }

        @Override
        public Enumeration<String> getParameterNames() {
            return Collections.enumeration(parameters.keySet());
        }
    }

    /**
     * Hides the type from Spring, which would otherwise parse the body: for the error page, which has no
     * use for it, and for a relayed upload, which still reads the type from the header.
     */
    private static final class WithoutMultipartBody extends WithQueryParametersOnly {

        WithoutMultipartBody(HttpServletRequest request) {
            super(request, Map.of());
        }

        @Override
        public String getContentType() {
            return null;
        }
    }
}
