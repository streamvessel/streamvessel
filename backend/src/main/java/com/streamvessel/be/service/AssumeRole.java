package com.streamvessel.be.service;

import com.streamvessel.be.repository.entity.S3ConnectionEntity;

/**
 * The role a connection authenticates through; {@code null} where it has none.
 *
 * @param roleArn     the role to assume, or null off AWS
 * @param externalId  the trust policy's {@code sts:ExternalId}, or null
 * @param stsEndpoint STS endpoint override, or null: the storage endpoint off AWS, AWS STS on AWS
 * @param sessionName the {@code RoleSessionName}, which the role owner's CloudTrail shows
 */
public record AssumeRole(String roleArn, String externalId, String stsEndpoint, String sessionName) {

    private static final String SESSION_PREFIX = "streamvessel-";

    /** For a connection tested before it is saved, which has no id yet. */
    private static final String UNSAVED = SESSION_PREFIX + "test";

    public AssumeRole {
        roleArn = trimmedOrNull(roleArn);
        externalId = trimmedOrNull(externalId);
        stsEndpoint = trimmedOrNull(stsEndpoint);
    }

    public static AssumeRole of(S3ConnectionEntity connection) {
        return new AssumeRole(
                connection.getRoleArn(),
                connection.getExternalId(),
                connection.getStsEndpoint(),
                sessionNameFor(connection));
    }

    /** How every role field is read from a form: blank means absent. */
    public static String trimmedOrNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }

    /** {@code RoleSessionName} must match {@code [\w+=,.@-]{2,64}} — a UUID does. */
    public static String sessionNameFor(S3ConnectionEntity connection) {
        return connection == null || connection.getId() == null ? UNSAVED : SESSION_PREFIX + connection.getId();
    }
}
