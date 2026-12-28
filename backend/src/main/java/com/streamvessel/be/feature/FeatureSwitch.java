package com.streamvessel.be.feature;

import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.core.env.Environment;

/**
 * Each optional feature's switch: its property and its default. Every reader goes through here, so
 * all read a switch the same way. Read as a converted boolean: yes, on and 1 count as on.
 */
public enum FeatureSwitch {
    SHARING("app.share.enabled", true),
    PUBLIC_LINKS("app.public-links.enabled", true),
    MCP("app.mcp.enabled", true),
    LOG_INGEST("app.ingest.enabled", false),
    AUTOMATIONS("app.automations.enabled", false),
    ZOOM("app.zoom.enabled", true),
    WEBEX("app.webex.enabled", true),
    MAINTENANCE("app.maintenance.enabled", true),
    ASSISTANT("app.assistant.enabled", false);

    private final String property;
    private final boolean onWhenUnset;

    FeatureSwitch(String property, boolean onWhenUnset) {
        this.property = property;
        this.onWhenUnset = onWhenUnset;
    }

    public String property() {
        return property;
    }

    public boolean isOn(Environment environment) {
        return Binder.get(environment).bind(property, Boolean.class).orElse(onWhenUnset);
    }
}
