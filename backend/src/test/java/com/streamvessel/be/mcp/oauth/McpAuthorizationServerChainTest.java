package com.streamvessel.be.mcp.oauth;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.StreamVesselApplication;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.oauth2.server.authorization.web.OAuth2AuthorizationEndpointFilter;
import org.springframework.security.web.FilterChainProxy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.test.context.aot.DisabledInAotMode;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

/**
 * The authorization server's chain sorts first, so its matcher is the only thing keeping it off
 * every other route: a widening would put the framework's session-reading authorize filter, or its
 * permit-all endpoints, in front of the app. This enumerates the routing table rather than sampling
 * it, like ClientTokenScopeGuardTest does for the client bearer chain.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@DisabledInAotMode
class McpAuthorizationServerChainTest {

    @Autowired
    private FilterChainProxy filterChainProxy;

    @Autowired
    @Qualifier("requestMappingHandlerMapping")
    private RequestMappingHandlerMapping handlerMapping;

    @Test
    void itIsTheFirstChain() {
        assertThat(filterChainProxy.getFilterChains().get(0)).isSameAs(authorizationServerChain());
    }

    @ParameterizedTest
    @CsvSource({
        "GET, /oauth/authorize",
        "POST, /oauth/authorize",
        "POST, /oauth/token",
        "POST, /oauth/register",
        "GET, /.well-known/oauth-authorization-server",
        "GET, /.well-known/oauth-protected-resource/mcp",
        "GET, /oauth/consent",
    })
    void itClaimsItsEndpoints(String method, String path) {
        assertThat(authorizationServerChain().matches(new MockHttpServletRequest(method, path)))
                .isTrue();
    }

    /** The OAuth2 login lives under /oauth2/ and /login/oauth2/; neither may reach this chain. */
    @ParameterizedTest
    @CsvSource({
        "GET, /oauth2/authorization/google",
        "GET, /login/oauth2/code/google",
        "POST, /oauth2/token",
        "POST, /oauth2/introspect",
        "POST, /oauth2/revoke",
        "GET, /oauth2/jwks",
        "POST, /mcp",
        "GET, /auth",
    })
    void itStaysOffTheLoginAndMcpPaths(String method, String path) {
        assertThat(authorizationServerChain().matches(new MockHttpServletRequest(method, path)))
                .isFalse();
    }

    @Test
    void itClaimsNoMappedRoute() {
        List<String> allRoutes = new ArrayList<>();
        List<String> matched = new ArrayList<>();
        handlerMapping.getHandlerMethods().forEach((info, method) -> {
            Set<String> patterns = info.getPathPatternsCondition() == null
                    ? Set.of()
                    : info.getPathPatternsCondition().getPatternValues();
            Set<RequestMethod> methods = info.getMethodsCondition().getMethods();
            for (String pattern : patterns) {
                String uri = pattern.replaceAll("\\{[^}]+}", "probe");
                for (RequestMethod requestMethod : methods.isEmpty() ? EnumSet.allOf(RequestMethod.class) : methods) {
                    String route = requestMethod.name() + " " + (uri.isEmpty() ? "/" : uri);
                    allRoutes.add(route);
                    if (authorizationServerChain()
                            .matches(new MockHttpServletRequest(requestMethod.name(), uri.isEmpty() ? "/" : uri))) {
                        matched.add(route);
                    }
                }
            }
        });

        assertThat(allRoutes)
                .as("the walk must reach the app's routes, or an empty walk would pass")
                .contains("GET /api/mcp/tokens", "POST /api/s3/connections");
        assertThat(matched).isEmpty();
    }

    private SecurityFilterChain authorizationServerChain() {
        return filterChainProxy.getFilterChains().stream()
                .filter(chain ->
                        chain.getFilters().stream().anyMatch(OAuth2AuthorizationEndpointFilter.class::isInstance))
                .findFirst()
                .orElseThrow();
    }
}
