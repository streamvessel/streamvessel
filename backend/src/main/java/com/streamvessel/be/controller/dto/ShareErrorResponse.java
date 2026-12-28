package com.streamvessel.be.controller.dto;

/** Body for a share-grant rejection — carries the reason a scope was refused instead of the bare
 *  {@code {"status":400,"error":"Bad Request"}} that Boot's default would otherwise leave. */
public record ShareErrorResponse(int status, String error, String message) {}
