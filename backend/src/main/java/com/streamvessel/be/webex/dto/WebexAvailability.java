package com.streamvessel.be.webex.dto;

import com.streamvessel.be.webex.WebexProperties;

/**
 * Which kinds of Webex connection this server can make, in Zoom's shape: none while the connector is
 * switched off, and the company one only with the Enterprise features on.
 */
public record WebexAvailability(boolean personal, boolean company) {

    public static WebexAvailability of(boolean switchedOn, WebexProperties properties, boolean companyOffered) {
        boolean available = switchedOn && properties.configured();
        return new WebexAvailability(available, available && companyOffered);
    }
}
