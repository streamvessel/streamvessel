package com.streamvessel.be.activity;

import com.streamvessel.be.service.storage.StorageGateway;

/** A gateway on a connection, with who is calling through it, for the changes its activity records. */
public record ActingGateway(StorageGateway gateway, ConnectionActor actor) {}
