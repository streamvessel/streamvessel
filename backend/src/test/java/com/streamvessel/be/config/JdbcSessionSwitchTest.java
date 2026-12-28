package com.streamvessel.be.config;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.boot.session.jdbc.autoconfigure.JdbcSessionAutoConfiguration;
import org.springframework.mock.env.MockEnvironment;

class JdbcSessionSwitchTest {

    private static final String[] CANDIDATES = {
        "org.springframework.boot.jdbc.autoconfigure.DataSourceAutoConfiguration",
        JdbcSessionAutoConfiguration.class.getName(),
        null
    };

    @Test
    void leavesJdbcSessionsOutByDefault_andNothingElse() {
        assertThat(switchFor(new MockEnvironment()).match(CANDIDATES, null)).containsExactly(true, false, true);
    }

    @Test
    void letsJdbcSessionsInWhenEnabled() {
        var environment = new MockEnvironment().withProperty(JdbcSessionSwitch.ENABLED, "true");

        assertThat(switchFor(environment).match(CANDIDATES, null)).containsExactly(true, true, true);
    }

    private static JdbcSessionSwitch switchFor(MockEnvironment environment) {
        var jdbcSessionSwitch = new JdbcSessionSwitch();
        jdbcSessionSwitch.setEnvironment(environment);
        return jdbcSessionSwitch;
    }
}
