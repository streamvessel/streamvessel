package com.streamvessel.be.mcp.transport;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletRequestWrapper;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.extern.slf4j.Slf4j;
import org.springframework.ai.mcp.server.webmvc.transport.WebMvcStreamableServerTransportProvider;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.web.servlet.function.ServerRequest;

/**
 * Ends a session the way the client's own {@code DELETE /mcp} would: through the transport's router,
 * the one public path to the remove on its private session map. The request it sends is the current
 * one recast as that {@code DELETE}, with its own attributes and without the caller's credentials or
 * body headers.
 */
@Slf4j
final class TransportSessionCloser implements McpSessionCapFilter.SessionCloser {

    private static final Set<String> NOT_FORWARDED =
            Set.of(HttpHeaders.AUTHORIZATION, HttpHeaders.CONTENT_TYPE, HttpHeaders.CONTENT_LENGTH);

    private final ObjectProvider<WebMvcStreamableServerTransportProvider> transport;

    TransportSessionCloser(ObjectProvider<WebMvcStreamableServerTransportProvider> transport) {
        this.transport = transport;
    }

    @Override
    public void close(HttpServletRequest current, String sessionId) {
        ServerRequest delete = ServerRequest.create(new DeleteNaming(current, sessionId), List.of());
        try {
            HttpStatus status = transport
                    .getObject()
                    .getRouterFunction()
                    .route(delete)
                    .map(handler -> {
                        try {
                            return HttpStatus.resolve(
                                    handler.handle(delete).statusCode().value());
                        } catch (Exception e) {
                            throw new IllegalStateException(e);
                        }
                    })
                    .orElse(null);
            // 404: the client ended it first, which is the outcome wanted.
            if (status != HttpStatus.OK && status != HttpStatus.NOT_FOUND) {
                log.warn("Evicted MCP session was not ended by the transport: {}", status);
            }
        } catch (RuntimeException e) {
            log.warn("Evicted MCP session was not ended by the transport: {}", e.toString());
        }
    }

    /** The current request as a {@code DELETE} carrying the session header, on attributes of its own. */
    private static final class DeleteNaming extends HttpServletRequestWrapper {

        private final String sessionId;
        private final Map<String, Object> attributes = new HashMap<>();

        DeleteNaming(HttpServletRequest request, String sessionId) {
            super(request);
            this.sessionId = sessionId;
        }

        @Override
        public String getMethod() {
            return HttpMethod.DELETE.name();
        }

        @Override
        public String getHeader(String name) {
            if (isSessionHeader(name)) {
                return sessionId;
            }
            return forwarded(name) ? super.getHeader(name) : null;
        }

        @Override
        public Enumeration<String> getHeaders(String name) {
            if (isSessionHeader(name)) {
                return Collections.enumeration(List.of(sessionId));
            }
            return forwarded(name) ? super.getHeaders(name) : Collections.emptyEnumeration();
        }

        @Override
        public Enumeration<String> getHeaderNames() {
            Set<String> names = new LinkedHashSet<>();
            Collections.list(super.getHeaderNames()).stream()
                    .filter(DeleteNaming::forwarded)
                    .forEach(names::add);
            names.add(McpSessionCapFilter.SESSION_HEADER);
            return Collections.enumeration(names);
        }

        @Override
        public String getContentType() {
            return null;
        }

        @Override
        public Object getAttribute(String name) {
            return attributes.get(name);
        }

        @Override
        public Enumeration<String> getAttributeNames() {
            return Collections.enumeration(attributes.keySet());
        }

        @Override
        public void setAttribute(String name, Object value) {
            attributes.put(name, value);
        }

        @Override
        public void removeAttribute(String name) {
            attributes.remove(name);
        }

        private static boolean isSessionHeader(String name) {
            return McpSessionCapFilter.SESSION_HEADER.equalsIgnoreCase(name);
        }

        private static boolean forwarded(String name) {
            return !isSessionHeader(name) && NOT_FORWARDED.stream().noneMatch(name::equalsIgnoreCase);
        }
    }
}
