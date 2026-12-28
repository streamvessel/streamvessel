package com.streamvessel.be.mcp.transport;

import static io.restassured.RestAssured.given;
import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.integration.AbstractS3E2ETest;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.mcp.token.McpTokenService;
import io.restassured.response.Response;
import jakarta.servlet.ServletContext;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import org.springframework.core.io.Resource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.web.FilterChainProxy;
import org.springframework.web.servlet.function.HandlerFunction;
import org.springframework.web.servlet.function.RequestPredicate;
import org.springframework.web.servlet.function.RequestPredicates;
import org.springframework.web.servlet.function.RouterFunction;
import org.springframework.web.servlet.function.RouterFunctions;
import org.springframework.web.servlet.function.ServerRequest;

/**
 * Every route Spring AI mounts has to land on {@link McpSecurityConfig}'s chain. A route outside it
 * is not anonymous, but it would be governed by the session chain — which accepts a browser session
 * where this endpoint accepts only tokens.
 *
 * <p>The routes are <em>enumerated</em>, never filtered by name or substring: filtering is how this
 * test fails open, and the route that matters is exactly the one mounted at a path nobody
 * predicted.
 *
 * <p>Extending {@link AbstractS3E2ETest} is load-bearing even though nothing here needs S3: it
 * keeps the context configuration byte-for-byte the e2e suite's, so Spring's context cache hands
 * back an already-booted context instead of adding one to the tier.
 */
class McpRouteCoverageE2ETest extends AbstractS3E2ETest {

    /**
     * The one bean Spring AI's streamable-HTTP transport registers, pinned by name so a starter
     * upgrade contributing a second router fails here rather than mounting itself unnoticed.
     */
    private static final String MCP_ROUTER_BEAN = "webMvcStreamableServerRouterFunction";

    @Autowired
    private ApplicationContext context;

    @Autowired
    private FilterChainProxy filterChainProxy;

    // A path no earlier chain claims reaches actuator's, whose matcher reads the application context
    // off the request's servlet context, so a probe request has to carry the real one.
    @Autowired
    private ServletContext servletContext;

    @Autowired
    private McpTokenService mcpTokenService;

    @Test
    void everyRouteTheMcpServerMountsResolvesToTheMcpSecurityChain() {
        assertThat(context.getBeanNamesForType(RouterFunction.class))
                .as("an unexpected RouterFunction bean is a new HTTP surface nobody has placed")
                .containsExactly(MCP_ROUTER_BEAN);

        List<MountedRoute> routes = mountedRoutes();
        assertThat(routes)
                .as("no routes enumerated — the walk found nothing and would pass on anything")
                .isNotEmpty();

        for (MountedRoute route : routes) {
            for (HttpMethod method : route.methods()) {
                assertThat(governedByTheMcpChain(method.name(), route.path()))
                        .as(
                                "%s %s is served outside McpSecurityConfig, so the session chain " + "governs it",
                                method, route.path())
                        .isTrue();
            }
        }

        // The check discriminates: /sse is where the deprecated SSE transport would mount if the
        // pinned protocol property ever drifted, and it resolves to the catch-all chain.
        assertThat(governedByTheMcpChain("GET", "/sse"))
                .as("every path resolves to the MCP chain, so the assertion above proves nothing")
                .isFalse();
    }

    /**
     * The same enumeration over the socket. Only {@link McpSecurityConfig}'s entry point sends
     * {@code WWW-Authenticate: Bearer resource_metadata=…} — the catch-all 401s bare or redirects to a login page.
     *
     * The token half is not decoration: because unmatched requests are denied, a 401 alone would
     * stay green against a route that does not exist at all.
     */
    @Test
    void everyMountedRouteChallengesAnonymouslyAndIsReachableWithAToken() {
        String token = mcpTokenService
                .mint(seedUser("mcp-route-coverage@example.com"), "routes", McpScope.READ.filePermissions(), null)
                .plaintext();

        List<MountedRoute> routes = mountedRoutes();
        // An enumeration that finds nothing would pass this method on a server mounting no routes.
        assertThat(routes)
                .as("no routes enumerated — the walk found nothing and would pass on anything")
                .isNotEmpty();

        for (MountedRoute route : routes) {
            for (HttpMethod method : route.methods()) {
                Response anonymous = given().request(method.name(), route.path());

                assertThat(anonymous.statusCode())
                        .as("anonymous %s %s", method, route.path())
                        .isEqualTo(401);
                assertThat(anonymous.header(HttpHeaders.WWW_AUTHENTICATE))
                        .as(
                                "%s %s answered 401 without the bearer challenge — something other "
                                        + "than McpSecurityConfig is handling it",
                                method, route.path())
                        .startsWith("Bearer resource_metadata=\"")
                        .endsWith("/be/.well-known/oauth-protected-resource/mcp\"");

                Response authenticated = given().header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                        .request(method.name(), route.path());

                // The transport rejects these bare requests on its own terms (no session id, no
                // event-stream Accept); what matters is that the answer comes from it at all.
                assertThat(authenticated.statusCode())
                        .as("positive control: %s %s must exist and accept the token", method, route.path())
                        .isNotEqualTo(401)
                        .isLessThan(500);
            }
        }
    }

    /** The first chain that claims the request — which is the one that will govern it. */
    private boolean governedByTheMcpChain(String method, String path) {
        MockHttpServletRequest request = new MockHttpServletRequest(servletContext, method, path);
        return filterChainProxy.getFilterChains().stream()
                .filter(chain -> chain.matches(request))
                .findFirst()
                .map(chain -> chain.getFilters().stream().anyMatch(McpTokenAuthenticationFilter.class::isInstance))
                .orElse(false);
    }

    private List<MountedRoute> mountedRoutes() {
        List<MountedRoute> routes = new ArrayList<>();
        context.getBeansOfType(RouterFunction.class)
                .values()
                .forEach(router -> router.accept(new RouteCollector(routes)));
        return routes;
    }

    private record MountedRoute(Set<HttpMethod> methods, String path) {

        @Override
        public String toString() {
            return methods + " " + path;
        }
    }

    /** Walks a {@link RouterFunction} and records the method/path pair behind every route. */
    private record RouteCollector(List<MountedRoute> routes) implements RouterFunctions.Visitor {

        @Override
        public void route(RequestPredicate predicate, HandlerFunction<?> handlerFunction) {
            PredicateReader reader = new PredicateReader();
            predicate.accept(reader);
            routes.add(new MountedRoute(reader.methods, reader.path));
        }

        @Override
        public void unknown(RouterFunction<?> routerFunction) {
            throw new AssertionError("router function this walk cannot read: " + routerFunction);
        }

        @Override
        public void startNested(RequestPredicate predicate) {}

        @Override
        public void endNested(RequestPredicate predicate) {}

        @Override
        public void resources(Function<ServerRequest, Optional<Resource>> lookupFunction) {}

        @Override
        public void attributes(Map<String, Object> attributes) {}
    }

    /**
     * Reads the method and path out of a route's predicate. Not {@code predicate.toString()}: a
     * test that greps that rendering for a slash cannot tell a path from a header value.
     */
    private static final class PredicateReader implements RequestPredicates.Visitor {

        private final Set<HttpMethod> methods = new LinkedHashSet<>();
        private String path = "<no path predicate>";

        @Override
        public void method(Set<HttpMethod> methods) {
            this.methods.addAll(methods);
        }

        @Override
        public void path(String pattern) {
            this.path = pattern;
        }

        // Still abstract on the interface, so it must be implemented; delete it once Spring removes it.
        @Override
        @SuppressWarnings("removal")
        public void pathExtension(String extension) {}

        @Override
        public void header(String name, String value) {}

        @Override
        public void param(String name, String value) {}

        @Override
        public void version(String version) {}

        @Override
        public void startAnd() {}

        @Override
        public void and() {}

        @Override
        public void endAnd() {}

        @Override
        public void startOr() {}

        @Override
        public void or() {}

        @Override
        public void endOr() {}

        @Override
        public void startNegate() {}

        @Override
        public void endNegate() {}

        @Override
        public void unknown(RequestPredicate predicate) {
            throw new AssertionError("route predicate this walk cannot read: " + predicate);
        }
    }
}
