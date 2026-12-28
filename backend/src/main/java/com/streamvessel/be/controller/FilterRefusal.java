package com.streamvessel.be.controller;

import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;

/** The {@code {"error": code}} answer of a filter that refuses a request before any controller. */
final class FilterRefusal {

    private FilterRefusal() {}

    static void answer(HttpServletResponse response, int status, String code) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json");
        response.getWriter().write("{\"error\":\"" + code + "\"}");
    }
}
