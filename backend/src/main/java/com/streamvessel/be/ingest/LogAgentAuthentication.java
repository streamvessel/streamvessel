package com.streamvessel.be.ingest;

import java.util.List;
import lombok.Getter;
import org.springframework.security.authentication.AbstractAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;

/**
 * An authenticated log agent, as read on this request. Carries {@code ROLE_LOG_AGENT} and never
 * {@code ROLE_USER}: it is not a user, and nothing outside {@code /ingest/**} accepts it.
 */
@Getter
public class LogAgentAuthentication extends AbstractAuthenticationToken {

    private final LogAgent agent;

    public LogAgentAuthentication(LogAgent agent) {
        super(List.of(new SimpleGrantedAuthority("ROLE_LOG_AGENT")));
        this.agent = agent;
        setAuthenticated(true);
    }

    @Override
    public Object getCredentials() {
        return null;
    }

    @Override
    public Object getPrincipal() {
        return agent.getId();
    }
}
