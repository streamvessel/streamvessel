package com.streamvessel.be.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.security.CookieCsrfFilter;
import com.streamvessel.be.security.client.ClientTokenAuthenticationFilter;
import jakarta.servlet.Filter;
import jakarta.servlet.ServletContext;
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
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.web.FilterChainProxy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.test.context.aot.DisabledInAotMode;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

/**
 * The client bearer chain must authorize {@code /api/**} plus {@code GET /auth} and
 * {@code DELETE /auth/token}, and nothing else. Its {@code securityMatcher} is the only thing
 * enforcing the boundary: the application has no method security at all, and no controller can
 * tell a bearer principal from a session principal, so a widening onto the anonymous sign-in
 * routes produces no behavioural symptom anywhere. So this enumerates the routing table rather
 * than sampling it.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@DisabledInAotMode
class ClientTokenScopeGuardTest {

    private static final List<String> AUTHORIZED_AUTH_ROUTES = List.of("GET /auth", "DELETE /auth/token");

    @Autowired
    private FilterChainProxy filterChainProxy;

    // A request no earlier chain claims reaches actuator's chain, whose matcher reads the application
    // context off the request's servlet context, so a probe request has to carry the real one.
    @Autowired
    private ServletContext servletContext;

    // Qualified by bean name: the actuator contributes its own RequestMappingInfoHandlerMapping
    // beans, and by-type injection here must not become ambiguous on a Boot upgrade.
    @Autowired
    @Qualifier("requestMappingHandlerMapping")
    private RequestMappingHandlerMapping handlerMapping;

    /**
     * Every other assertion here probes with a bearer header. If a header-less probe matched, or a
     * bearer one did not, the enumeration below would be measuring nothing.
     */
    @Test
    void theProbeIsNotVacuous() {
        assertThat(clientChain().matches(bearerRequest("GET", "/auth"))).isTrue();
        // Pinned against the matcher directly, so this holds whether or not a controller is mapped.
        assertThat(clientChain().matches(bearerRequest("DELETE", "/auth/token")))
                .isTrue();

        // A header-less GET /auth must NOT select this chain — that is what preserves the web
        // app's anonymous {status:false} on the catch-all.
        assertThat(clientChain().matches(plainRequest("GET", "/auth"))).isFalse();
        assertThat(clientChain().matches(plainRequest("DELETE", "/auth/token"))).isFalse();
    }

    @Test
    void theChainClaimsTheAccountApiAndNoMappedRouteOutsideIt() {
        List<String> allRoutes = new ArrayList<>();
        List<String> matched = new ArrayList<>();

        handlerMapping.getHandlerMethods().forEach((info, method) -> {
            Set<String> patterns = info.getPathPatternsCondition() == null
                    ? Set.of()
                    : info.getPathPatternsCondition().getPatternValues();
            Set<RequestMethod> methods = info.getMethodsCondition().getMethods();
            for (String pattern : patterns) {
                // {id}-style variables are not valid URIs, so they are substituted before probing.
                String uri = pattern.replaceAll("\\{[^}]+}", "probe");
                if (uri.isEmpty()) {
                    uri = "/";
                }
                // A mapping that declares no method answers all of them, so probing only GET would
                // leave a widening reachable by DELETE invisible.
                for (RequestMethod requestMethod : methods.isEmpty() ? EnumSet.allOf(RequestMethod.class) : methods) {
                    String route = requestMethod.name() + " " + uri;
                    allRoutes.add(route);
                    if (clientChain().matches(bearerRequest(requestMethod.name(), uri))) {
                        matched.add(route);
                    }
                }
            }
        });

        assertThat(allRoutes)
                .as("the enumeration must reach both the routes this chain owns and the ones it is "
                        + "kept away from — an empty or truncated walk would pass while matching "
                        + "everything")
                .contains(
                        "GET /auth",
                        "POST /api/s3/connections",
                        "GET /api/s3/connections",
                        "POST /auth/token/exchange");

        assertThat(matched)
                .containsExactlyInAnyOrderElementsOf(allRoutes.stream()
                        .filter(ClientTokenScopeGuardTest::authorized)
                        .toList());
    }

    private static boolean authorized(String route) {
        return AUTHORIZED_AUTH_ROUTES.contains(route)
                || route.substring(route.indexOf(' ') + 1).startsWith("/api/");
    }

    /**
     * The sign-in endpoints sit under /auth/token like the revoke route this chain does own, so
     * they are the likeliest place for the matcher to widen by accident. They are anonymous: a
     * caller presenting a bearer to one of them must still be handled by the catch-all.
     */
    @ParameterizedTest
    @CsvSource({"POST,/auth/token/exchange", "POST,/auth/token/otp", "POST,/auth/token/otp/request"})
    void theAnonymousSignInRoutesAreNotClaimedByTheBearerChain(String method, String uri) {
        assertThat(clientChain().matches(bearerRequest(method, uri))).isFalse();
    }

    /**
     * These are served by a RouterFunction, by filters, or by the actuator mapping, so the
     * enumeration above cannot see them and a widening onto any of them would stay green.
     *
     * {@code /oauth2/authorization/**} staying on the catch-all is also what keeps
     * {@code PrincipalFingerprint} correct: it fingerprints the address behind the authentication
     * in the security context when an OAuth2 authorization request is built, and a client token
     * has no address to fingerprint.
     */
    @ParameterizedTest
    @CsvSource({
        "POST,/mcp",
        "GET,/mcp",
        "POST,/logout",
        "GET,/oauth2/authorization/google",
        "GET,/login/oauth2/code/google",
        "GET,/actuator/health"
    })
    void routesOutsideTheHandlerMappingAreNotMatched(String method, String uri) {
        assertThat(clientChain().matches(bearerRequest(method, uri))).isFalse();
    }

    /**
     * The catch-all claims {@code /auth} too, so ordering — not matching — is what routes a bearer
     * request to this chain. Both chains are found by filter content: the sorted list's positions
     * are what is under test, so reading a chain out of it by index would assume the answer.
     */
    @Test
    void theClientChainIsConsultedBeforeTheCatchAll() {
        SecurityFilterChain catchAll = chainCarrying(CookieCsrfFilter.class);
        assertThat(catchAll.matches(bearerRequest("GET", "/auth"))).isTrue();

        List<SecurityFilterChain> chains = filterChainProxy.getFilterChains();
        assertThat(chains.indexOf(clientChain())).isLessThan(chains.indexOf(catchAll));

        assertThat(firstChainFor(bearerRequest("GET", "/auth"))).isSameAs(clientChain());
        assertThat(firstChainFor(bearerRequest("DELETE", "/auth/token"))).isSameAs(clientChain());
        assertThat(firstChainFor(bearerRequest("GET", "/api/s3/connections"))).isSameAs(clientChain());
        // And the sign-in routes a client token must never claim still land on the session chain.
        assertThat(firstChainFor(bearerRequest("POST", "/auth/token/otp"))).isSameAs(catchAll);
        assertThat(firstChainFor(bearerRequest("POST", "/auth/token/exchange"))).isSameAs(catchAll);
    }

    private SecurityFilterChain clientChain() {
        return chainCarrying(ClientTokenAuthenticationFilter.class);
    }

    private SecurityFilterChain chainCarrying(Class<? extends Filter> type) {
        List<SecurityFilterChain> carriers = filterChainProxy.getFilterChains().stream()
                .filter(chain -> chain.getFilters().stream().anyMatch(type::isInstance))
                .toList();
        assertThat(carriers)
                .as("exactly one chain must carry %s", type.getSimpleName())
                .hasSize(1);
        return carriers.getFirst();
    }

    private SecurityFilterChain firstChainFor(MockHttpServletRequest request) {
        return filterChainProxy.getFilterChains().stream()
                .filter(chain -> chain.matches(request))
                .findFirst()
                .orElseThrow(() ->
                        new AssertionError("no chain claims " + request.getMethod() + " " + request.getRequestURI()));
    }

    private MockHttpServletRequest bearerRequest(String method, String uri) {
        MockHttpServletRequest request = plainRequest(method, uri);
        request.addHeader(HttpHeaders.AUTHORIZATION, "Bearer svcs_probe");
        return request;
    }

    private MockHttpServletRequest plainRequest(String method, String uri) {
        return new MockHttpServletRequest(servletContext, method, uri);
    }
}
