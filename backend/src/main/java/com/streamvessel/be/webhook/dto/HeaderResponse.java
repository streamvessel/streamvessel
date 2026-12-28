package com.streamvessel.be.webhook.dto;

/** A revealed header; each reveal is recorded in the automation's activity. */
public record HeaderResponse(String name, String value) {}
