package com.streamvessel.be.mcp.audit;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * @param exportMaxRows the most rows one CSV export writes, newest first. Bounds what a download
 *                      costs the server and what the browser holds as one file.
 */
@ConfigurationProperties(prefix = "app.mcp.audit-log")
public record AuditLogProperties(@DefaultValue("100000") int exportMaxRows) {}
