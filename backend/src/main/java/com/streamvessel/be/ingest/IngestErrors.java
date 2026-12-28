package com.streamvessel.be.ingest;

import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.MediaType;
import tools.jackson.databind.json.JsonMapper;

/** Writes {@code {error, error_description}} from inside the filter chain, where no advice runs. */
final class IngestErrors {

    private IngestErrors() {}

    private static final JsonMapper JSON = JsonMapper.builder().build();

    static void write(HttpServletResponse response, IngestException refusal) throws IOException {
        write(response, refusal.getStatus().value(), refusal.getError(), refusal.getMessage());
    }

    static void write(HttpServletResponse response, int status, String error, String description) throws IOException {
        // setStatus, not sendError: sendError triggers an ERROR dispatch to /error, which this
        // stateless chain has no reason to involve.
        response.setStatus(status);
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        response.setCharacterEncoding(StandardCharsets.UTF_8.name());
        response.getWriter().write(JSON.writeValueAsString(body(error, description)));
    }

    /** The one builder of the body, for the filter chain here and for {@link IngestExceptionHandler}. */
    static Map<String, String> body(String error, String description) {
        Map<String, String> body = new LinkedHashMap<>();
        body.put("error", error);
        body.put("error_description", description);
        return body;
    }
}
