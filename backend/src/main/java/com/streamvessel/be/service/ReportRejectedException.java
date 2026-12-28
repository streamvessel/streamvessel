package com.streamvessel.be.service;

import lombok.Getter;

/**
 * A rejection the caller is told about, carrying the status and the short code the endpoint
 * answers with. No cause is attached: nothing about the internals belongs in a public response.
 * Every PublicSupportController answers it as {"error": code}.
 */
@Getter
public class ReportRejectedException extends RuntimeException {

    private final int status;
    private final String code;

    public ReportRejectedException(int status, String code) {
        super(code);
        this.status = status;
        this.code = code;
    }
}
