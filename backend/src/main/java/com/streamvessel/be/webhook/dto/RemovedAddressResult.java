package com.streamvessel.be.webhook.dto;

/** @param automationsWaitingForApproval the running automations sending there, now waiting for the address to be approved again */
public record RemovedAddressResult(long automationsWaitingForApproval) {}
