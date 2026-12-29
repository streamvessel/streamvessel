package com.streamvessel.be.install;

import com.streamvessel.be.webex.dto.WebexAvailability;
import com.streamvessel.be.zoom.dto.ZoomAvailability;

/**
 * Which optional features this server serves. Every app hides what is off. Each boolean but
 * {@code connectionReports}, {@code shareHistory} and {@code keyHistory} is the switch of the same
 * name in {@code FeatureSwitches}.
 *
 * @param zoom              which kinds of Zoom connection can be made: switched on and the kind's
 *                          app configured
 * @param webex             the same for Webex
 * @param connectionReports the connection issue report ({@code app.support.report.enabled})
 * @param shareHistory      a share can carry History, so an invite offers it before any share
 *                          exists: sharing is on, on a server that has it
 * @param keyHistory        an AI app key can hold See history and Purge history, so the key form
 *                          offers them: MCP is on, on a server that has them
 */
public record InstallFeatures(
        boolean sharing,
        boolean publicLinks,
        boolean mcp,
        boolean logIngest,
        boolean automations,
        ZoomAvailability zoom,
        WebexAvailability webex,
        boolean connectionReports,
        boolean maintenance,
        boolean assistant,
        boolean shareHistory,
        boolean keyHistory) {}
