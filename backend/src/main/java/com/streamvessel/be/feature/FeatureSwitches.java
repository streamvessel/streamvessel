package com.streamvessel.be.feature;

import com.streamvessel.be.repository.entity.Connector;

/**
 * Which optional features this install serves, read once at start-up from each {@link FeatureSwitch}
 * of the same name and reported in {@code GET /api/install/config}, so every app hides what is off.
 */
public record FeatureSwitches(
        boolean sharing,
        boolean publicLinks,
        boolean mcp,
        boolean logIngest,
        boolean automations,
        boolean zoom,
        boolean webex,
        boolean maintenance,
        boolean assistant) {

    /** Every switch but the assistant's, which is then off. */
    public FeatureSwitches(
            boolean sharing,
            boolean publicLinks,
            boolean mcp,
            boolean logIngest,
            boolean automations,
            boolean zoom,
            boolean webex,
            boolean maintenance) {
        this(sharing, publicLinks, mcp, logIngest, automations, zoom, webex, maintenance, false);
    }

    /** Whether a connection of this kind may be used: a connector with no switch of its own is on. */
    public boolean connectorOn(Connector connector) {
        return switch (connector) {
            case ZOOM -> zoom;
            case WEBEX -> webex;
            case S3, GITHUB, DRIVE, AZURE -> true;
        };
    }
}
