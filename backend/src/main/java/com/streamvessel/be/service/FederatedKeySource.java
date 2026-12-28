package com.streamvessel.be.service;

import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.S3ClientProvider.ConnectionCredentials;
import software.amazon.awssdk.auth.credentials.AwsCredentials;

/**
 * Where a federated connection's keys come from: a storage provider's sign-in, an Enterprise feature
 * ({@code ee/}, {@code FederatedKeys}). Without a bean of it such a connection has no keys, and every
 * use of it is refused with {@code FederatedKeysUnavailableException}.
 */
public interface FederatedKeySource {

    /** The owner's keys for a federated connection. */
    ConnectionCredentials keysFor(S3ConnectionEntity connection);

    /** Drops {@code refused}, keys the storage answered {@code ExpiredToken} to, so the next request gets new ones. */
    void dropRefused(S3ConnectionEntity connection, AwsCredentials refused);

    /** Drops every key held for the user in this process, as logout does. */
    void forget(long userId);
}
