package com.streamvessel.be.zoom.dto;

import com.streamvessel.be.zoom.ZoomKind;
import com.streamvessel.be.zoom.ZoomProperties;

/**
 * Which kinds of Zoom connection this server can make: none while the connector is switched off, and
 * the company one only with the Enterprise features on.
 */
public record ZoomAvailability(boolean personal, boolean company) {

    public static ZoomAvailability of(boolean switchedOn, ZoomProperties properties, boolean companyOffered) {
        return new ZoomAvailability(
                switchedOn && properties.configured(ZoomKind.PERSONAL),
                switchedOn && companyOffered && properties.configured(ZoomKind.COMPANY));
    }
}
