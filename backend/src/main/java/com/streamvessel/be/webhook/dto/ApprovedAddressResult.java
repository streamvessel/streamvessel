package com.streamvessel.be.webhook.dto;

/**
 * @param automationsStarted automations on this host that run now it is approved; paused or
 *                           turned-off ones keep their state
 */
public record ApprovedAddressResult(ApprovedAddressResponse address, long automationsStarted) {}
