package com.streamvessel.be.ee;

import com.streamvessel.be.repository.UserRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/** Says once per start that the Enterprise features are on, under which terms, and how many accounts count. */
@Slf4j
@Component
@ConditionalOnEnterprise
@RequiredArgsConstructor
public class EnterpriseNotice {

    /** Free in production up to this many users, LICENSE_ENTERPRISE section 2. Nothing enforces it. */
    static final int FREE_USERS = 10;

    private final UserRepository users;

    @EventListener(ApplicationReadyEvent.class)
    public void announce() {
        log.info(
                "Enterprise features are on under LICENSE_ENTERPRISE: free in production for up to {} users across"
                        + " all of your installs, a paid license beyond that",
                FREE_USERS);
        // Boot ends the process when a listener of this event throws, and a count is not worth that.
        try {
            log.info("This install has {} accounts", users.count());
        } catch (RuntimeException e) {
            log.warn("Could not count this install's accounts", e);
        }
    }
}
