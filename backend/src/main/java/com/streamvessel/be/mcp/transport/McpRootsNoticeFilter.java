package com.streamvessel.be.mcp.transport;

import com.streamvessel.be.util.CachedBodyRequest;
import io.modelcontextprotocol.spec.McpSchema;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.web.filter.OncePerRequestFilter;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Answers the client's {@code notifications/roots/list_changed} with 202 and never hands it to the
 * transport. See docs/design-notes/mcp-server.md, Roots notice.
 *
 * Not a bean, for the same reason {@link McpTokenAuthenticationFilter} is not:
 * {@link McpSecurityConfig} constructs it inline.
 */
public class McpRootsNoticeFilter extends OncePerRequestFilter {

    static final int MAX_INSPECTED_BYTES = 1024;

    private static final JsonMapper JSON = JsonMapper.builder().build();

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain filterChain)
            throws ServletException, IOException {
        long length = request.getContentLengthLong();
        if (!HttpMethod.POST.matches(request.getMethod()) || length < 0 || length > MAX_INSPECTED_BYTES) {
            filterChain.doFilter(request, response);
            return;
        }
        byte[] body;
        try {
            body = request.getInputStream().readNBytes((int) length);
        } catch (IOException e) {
            // What the transport answers a body it cannot read; letting it escape is an ERROR dispatch.
            response.setStatus(HttpStatus.BAD_REQUEST.value());
            return;
        }
        if (isRootsNotice(body)) {
            response.setStatus(HttpStatus.ACCEPTED.value());
            return;
        }
        filterChain.doFilter(new CachedBodyRequest(request, body), response);
    }

    private static boolean isRootsNotice(byte[] body) {
        try {
            JsonNode message = JSON.readTree(body);
            return !message.has("id")
                    && McpSchema.METHOD_NOTIFICATION_ROOTS_LIST_CHANGED.equals(
                            message.path("method").asString(null));
        } catch (JacksonException e) {
            return false;
        }
    }
}
