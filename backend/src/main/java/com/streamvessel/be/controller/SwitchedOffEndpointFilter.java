package com.streamvessel.be.controller;

import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Set;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.core.Ordered;

/**
 * Answers 404 on a switched-off path before anything reads the body: a support endpoint that is
 * off, email login, or a feature switched off ({@code FeatureSwitchConfiguration}). A check inside the
 * handler would come too late: the body is buffered, size-checked and resolved first, so an off
 * endpoint would still answer 400, 413 or 415 and reveal that it exists.
 */
public class SwitchedOffEndpointFilter implements Filter {

    private final Set<String> passedThrough;

    private SwitchedOffEndpointFilter(Set<String> passedThrough) {
        this.passedThrough = passedThrough;
    }

    /**
     * Answers 404 on these servlet patterns (relative to the context path; {@code /x/*} also matches
     * {@code /x}), ordered ahead of Spring Security, whose authentication and CORS checks would
     * otherwise answer first and reveal that the path exists.
     */
    public static FilterRegistrationBean<Filter> registration(String name, String... paths) {
        return registration(name, Set.of(), paths);
    }

    /**
     * As {@link #registration(String, String...)}, but the exact paths in {@code passedThrough}
     * (relative to the context path) go on to their handler, which answers for a feature that is off.
     */
    public static FilterRegistrationBean<Filter> registration(String name, Set<String> passedThrough, String... paths) {
        FilterRegistrationBean<Filter> registration =
                new FilterRegistrationBean<>(new SwitchedOffEndpointFilter(passedThrough));
        registration.setName(name);
        registration.addUrlPatterns(paths);
        registration.setOrder(Ordered.HIGHEST_PRECEDENCE);
        return registration;
    }

    @Override
    public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain)
            throws IOException, ServletException {
        var httpRequest = (HttpServletRequest) request;
        // The decoded path the container routes on, without path parameters such as ;jsessionid.
        String pathInfo = httpRequest.getPathInfo();
        String path = httpRequest.getServletPath() + (pathInfo == null ? "" : pathInfo);
        if (passedThrough.contains(path)) {
            chain.doFilter(request, response);
            return;
        }
        FilterRefusal.answer((HttpServletResponse) response, HttpServletResponse.SC_NOT_FOUND, "not_found");
    }
}
