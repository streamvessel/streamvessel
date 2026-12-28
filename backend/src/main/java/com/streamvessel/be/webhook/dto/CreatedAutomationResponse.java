package com.streamvessel.be.webhook.dto;

/**
 * {@code 201} for {@code POST /api/webhooks}.
 *
 * @param secret      the generated signing secret; null when the caller supplied one or turned the
 *                    signature off. A custom automation's secret can be revealed later
 * @param approvalUrl set when {@code automation.status} is {@code pending_approval}: the web app page
 *                    where the user approves {@code automation.targetHost}
 */
public record CreatedAutomationResponse(AutomationResponse automation, String secret, String approvalUrl) {}
