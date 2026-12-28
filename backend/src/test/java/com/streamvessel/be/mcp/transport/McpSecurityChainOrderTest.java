package com.streamvessel.be.mcp.transport;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.StreamVesselApplication;
import jakarta.servlet.Filter;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.config.ConfigurableListableBeanFactory;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.annotation.Order;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.web.FilterChainProxy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.aot.DisabledInAotMode;

/**
 * The MCP chain only protects /mcp because it is consulted first — the catch-all chain matches
 * every path, so whichever chain sorts first wins the route. A behavioural probe cannot tell the
 * two orderings apart (both 401 an anonymous request), so this inspects the sorted chain list.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@DisabledInAotMode
class McpSecurityChainOrderTest {

    @Autowired
    private FilterChainProxy filterChainProxy;

    @Autowired
    private ConfigurableListableBeanFactory beanFactory;

    @Test
    void theMcpChainIsConsultedBeforeTheCatchAllChain() {
        List<SecurityFilterChain> chains = filterChainProxy.getFilterChains();
        // No count assertion: how many chains this app has is not an MCP fact, and asserting it
        // here means every future chain edits this test. What matters is which chain claims /mcp.

        // The first chain that matches /mcp is the one that serves it. The authorization server's
        // chain sorts ahead of this one but matches only its own endpoints.
        SecurityFilterChain mcpChain = firstMatching(chains, "/mcp");
        assertThat(mcpChain.getFilters()).hasAtLeastOneElementOfType(McpTokenAuthenticationFilter.class);
        assertThat(mcpChain.matches(request("/mcp"))).isTrue();
        assertThat(mcpChain.matches(request("/mcp/message"))).isTrue();
        // The bearer chain must not reach the session-authenticated app surface.
        assertThat(mcpChain.matches(request("/api/s3/connections"))).isFalse();

        SecurityFilterChain catchAll = chains.get(chains.size() - 1);
        assertThat(catchAll.getFilters()).noneMatch(McpTokenAuthenticationFilter.class::isInstance);
        assertThat(catchAll.matches(request("/api/s3/connections"))).isTrue();
        // It matches /mcp as well, so ordering — not matching — is what keeps it off the route.
        assertThat(catchAll.matches(request("/mcp"))).isTrue();
    }

    /**
     * The session cap budgets by token, so it has to run once the bearer filter has resolved one:
     * ahead of it every request looks anonymous, and an unauthenticated caller could fill its map
     * with slots for tokens that do not exist.
     */
    @Test
    void theSessionCapRunsAfterTheBearerFilterThatIdentifiesTheToken() {
        List<Filter> filters =
                firstMatching(filterChainProxy.getFilterChains(), "/mcp").getFilters();

        assertThat(indexOf(filters, McpSessionCapFilter.class))
                .as("the session cap must sit after the bearer filter on the MCP chain (-1 above "
                        + "means it is not on the chain at all)")
                .isGreaterThan(indexOf(filters, McpTokenAuthenticationFilter.class));
    }

    private static int indexOf(List<Filter> filters, Class<? extends Filter> type) {
        for (int position = 0; position < filters.size(); position++) {
            if (type.isInstance(filters.get(position))) {
                return position;
            }
        }
        return -1;
    }

    /**
     * LOWEST_PRECEDENCE ties with any chain that declares no order (both Integer.MAX_VALUE), and a
     * tie is broken by registration order, which is filesystem-dependent. So "the catch-all sorts
     * last" holds only while every chain declares a distinct explicit order.
     */
    @Test
    void everySecurityFilterChainBeanDeclaresAnExplicitAndDistinctOrder() {
        assertEverySecurityFilterChainBeanDeclaresAnExplicitAndDistinctOrder(beanFactory);
    }

    private static void assertEverySecurityFilterChainBeanDeclaresAnExplicitAndDistinctOrder(
            ConfigurableListableBeanFactory beanFactory) {
        Map<String, Integer> declaredOrders = new LinkedHashMap<>();
        for (String beanName : beanFactory.getBeanNamesForType(SecurityFilterChain.class)) {
            Order order = beanFactory.findAnnotationOnBean(beanName, Order.class);
            assertThat(order)
                    .as("SecurityFilterChain bean '%s' declares no @Order", beanName)
                    .isNotNull();
            declaredOrders.put(beanName, order.value());
        }

        assertThat(declaredOrders.values()).doesNotHaveDuplicates();
    }

    private static SecurityFilterChain firstMatching(List<SecurityFilterChain> chains, String path) {
        return chains.stream()
                .filter(chain -> chain.matches(request(path)))
                .findFirst()
                .orElseThrow();
    }

    private static MockHttpServletRequest request(String path) {
        return new MockHttpServletRequest("POST", path);
    }

    /**
     * The guard above resolves to the server role with no {@code @ActiveProfiles}, so it never sees
     * {@link com.streamvessel.be.config.NoLoginSecurityConfig} — this covers the worker-role chain
     * set instead (MCP, client-token, no-login).
     */
    @Nested
    @ActiveProfiles("worker")
    // The test tier's application.properties shadows the main one, so it doesn't carry the poll
    // interval production gets unconditionally from the real base file.
    @TestPropertySource(properties = "transfer.worker.poll-interval=1s")
    class WorkerRoleChains {

        @Autowired
        private FilterChainProxy filterChainProxy;

        @Autowired
        private ConfigurableListableBeanFactory beanFactory;

        @Test
        void mcpIsStillClaimedByTheMcpChainAndEveryOrderIsDistinct() {
            // The authorization server is server-role only, so here the MCP chain is first outright.
            SecurityFilterChain mcpChain = filterChainProxy.getFilterChains().get(0);
            assertThat(mcpChain.getFilters()).hasAtLeastOneElementOfType(McpTokenAuthenticationFilter.class);
            assertThat(mcpChain.matches(request("/mcp"))).isTrue();
            assertThat(mcpChain.matches(request("/mcp/message"))).isTrue();
            assertThat(mcpChain.matches(request("/api/s3/connections"))).isFalse();

            assertEverySecurityFilterChainBeanDeclaresAnExplicitAndDistinctOrder(beanFactory);
        }
    }
}
