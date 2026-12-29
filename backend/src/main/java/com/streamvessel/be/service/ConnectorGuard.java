package com.streamvessel.be.service;

import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/**
 * Refuses an S3-only operation on a connection of another connector. A 400, naming the connector
 * that was found: a 409 already means a stored secret that will not decrypt, which is what an
 * unguarded row reaches, and the two must not read alike.
 */
public final class ConnectorGuard {

    private ConnectorGuard() {}

    public static void requireS3(S3ConnectionEntity connection) {
        Connector connector = Connector.orDefault(connection.getConnector());
        if (connector != Connector.S3) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, refusal(connector));
        }
    }

    public static void requireObjectStorage(S3ConnectionEntity connection) {
        if (!isObjectStorage(connection.getConnector())) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "That is only available on an S3 or an Azure connection; this one is a %s connection."
                            .formatted(Connector.orDefault(connection.getConnector())
                                    .wireName()));
        }
    }

    public static boolean isObjectStorage(Connector connector) {
        Connector actual = Connector.orDefault(connector);
        return actual == Connector.S3 || actual == Connector.AZURE;
    }

    public static boolean isAzure(S3ConnectionEntity connection) {
        return Connector.orDefault(connection.getConnector()) == Connector.AZURE;
    }

    public static boolean isS3(S3ConnectionEntity connection) {
        return Connector.orDefault(connection.getConnector()) == Connector.S3;
    }

    public static String refusal(Connector connector) {
        return "That is only available on an S3 connection; this one is a %s connection."
                .formatted(Connector.orDefault(connector).wireName());
    }

    /**
     * The same refusal in words a model can act on. The MCP layer echoes a reason only for a 404
     * and flattens every other status, so a refusal that travels as a status would reach the model
     * as "the request could not be completed" and invite a retry.
     */
    public static String toolRefusal(Connector connector) {
        return "This is a %s connection. Every tool here works on S3 or Azure Blob Storage, so none of "
                        .formatted(Connector.orDefault(connector).wireName())
                + "them apply to it; retrying will not help.";
    }
}
