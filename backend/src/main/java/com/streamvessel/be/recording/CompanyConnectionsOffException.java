package com.streamvessel.be.recording;

import lombok.Getter;

/**
 * A company-wide connection on a server that does not offer them: the Enterprise features are off, or
 * this build has none. Its tokens and its archive rule are kept, and work again once they are on.
 */
@Getter
public class CompanyConnectionsOffException extends RuntimeException {

    private final String provider;

    /** {@code provider} is the name users read, e.g. {@code Zoom}. */
    public CompanyConnectionsOffException(String provider) {
        super(message(provider));
        this.provider = provider;
    }

    public static String message(String provider) {
        return "Company-wide " + provider + " connections are an Enterprise feature, which is not turned on"
                + " on this server.";
    }
}
