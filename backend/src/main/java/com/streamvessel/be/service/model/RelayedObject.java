package com.streamvessel.be.service.model;

/** One object of a browser copy between two connections: where it is read, and where it lands. */
public record RelayedObject(String sourceKey, String key) {}
