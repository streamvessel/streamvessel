package com.streamvessel.be.enterprise;

import org.springframework.core.env.Environment;

/** Whether this install turned the Enterprise features on, which accepts LICENSE_ENTERPRISE. Off by default. */
public final class EnterpriseSwitch {

    public static final String PROPERTY = "app.enterprise.enabled";

    private EnterpriseSwitch() {}

    /** Read as {@code @ConditionalOnBooleanProperty} reads it, so the check and the beans never disagree. */
    public static boolean isOn(Environment environment) {
        return "true".equalsIgnoreCase(environment.getProperty(PROPERTY));
    }
}
