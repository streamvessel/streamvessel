package com.streamvessel.be.ingest;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.security.CookieCsrfFilter;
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
 * The ingest chain must claim {@code /ingest/**} and nothing else, and it must be the only chain
 * that can authenticate an {@code svla_} token — so an agent token reaches nothing outside ingest.
 * Enumerates the routing table rather than sampling it, as ClientTokenScopeGuardTest does.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@DisabledInAotMode
class IngestScopeGuardTest {

    @Autowired
    private FilterChainProxy filterChainProxy;

    @Autowired
    private ServletContext servletContext;

    @Autowired
    @Qualifier("requestMappingHandlerMapping")
    private RequestMappingHandlerMapping handlerMapping;

    @Test
    void theChainClaimsIngestAndNoMappedRouteOutsideIt() {
        List<String> allRoutes = new ArrayList<>();
        List<String> matched = new ArrayList<>();

        handlerMapping.getHandlerMethods().forEach((info, method) -> {
            Set<String> patterns = info.getPathPatternsCondition() == null
                    ? Set.of()
                    : info.getPathPatternsCondition().getPatternValues();
            Set<RequestMethod> methods = info.getMethodsCondition().getMethods();
            for (String pattern : patterns) {
                String uri = pattern.replaceAll("\\{[^}]+}", "probe");
                if (uri.isEmpty()) {
                    uri = "/";
                }
                for (RequestMethod requestMethod : methods.isEmpty() ? EnumSet.allOf(RequestMethod.class) : methods) {
                    String route = requestMethod.name() + " " + uri;
                    allRoutes.add(route);
                    // Probed with and without the agent bearer: the chain selects on the path alone.
                    if (ingestChain().matches(agentRequest(requestMethod.name(), uri))
                            || ingestChain().matches(plainRequest(requestMethod.name(), uri))) {
                        matched.add(route);
                    }
                }
            }
        });

        assertThat(allRoutes)
                .as("the walk must reach the ingest routes and the account API beside them")
                .contains(
                        "POST /ingest/oauth/token",
                        "POST /ingest/uploads",
                        "POST /ingest/leases",
                        "POST /api/ingest/agents",
                        "GET /api/s3/connections");

        assertThat(matched)
                .containsExactlyInAnyOrderElementsOf(allRoutes.stream()
                        .filter(route -> route.substring(route.indexOf(' ') + 1).startsWith("/ingest/"))
                        .toList());
    }

    /**
     * No other chain carries the agent filter, and every other request an agent bearer can make
     * lands on a chain that cannot read it — so on those it is merely anonymous.
     */
    @ParameterizedTest
    @CsvSource({
        "GET,/api/s3/connections",
        "POST,/api/ingest/agents",
        "GET,/auth",
        "POST,/mcp",
        "GET,/mcp",
        "POST,/oauth2/token",
        "GET,/actuator/health"
    })
    void anAgentTokenIsReadByNoOtherChain(String method, String uri) {
        SecurityFilterChain chain = firstChainFor(agentRequest(method, uri));
        assertThat(chain).isNotSameAs(ingestChain());
        assertThat(chain.getFilters()).noneMatch(LogAgentTokenFilter.class::isInstance);
    }

    /** The catch-all would also claim /ingest/**, so ordering is what routes it here. */
    @ParameterizedTest
    @CsvSource({"POST,/ingest/oauth/token", "POST,/ingest/uploads", "POST,/ingest/leases", "GET,/ingest/anything"})
    void ingestRequestsReachTheIngestChainBeforeTheCatchAll(String method, String uri) {
        assertThat(chainCarrying(CookieCsrfFilter.class).matches(plainRequest(method, uri)))
                .isTrue();
        assertThat(firstChainFor(plainRequest(method, uri))).isSameAs(ingestChain());
        assertThat(firstChainFor(agentRequest(method, uri))).isSameAs(ingestChain());
    }

    private SecurityFilterChain ingestChain() {
        return chainCarrying(LogAgentTokenFilter.class);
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

    private MockHttpServletRequest agentRequest(String method, String uri) {
        MockHttpServletRequest request = plainRequest(method, uri);
        request.addHeader(HttpHeaders.AUTHORIZATION, "Bearer svla_probe");
        return request;
    }

    private MockHttpServletRequest plainRequest(String method, String uri) {
        return new MockHttpServletRequest(servletContext, method, uri);
    }
}
