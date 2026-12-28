package com.streamvessel.be.recording.token;

import jakarta.persistence.LockModeType;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

public interface OAuthConnectionTokenRepository extends JpaRepository<OAuthConnectionToken, UUID> {

    /**
     * {@code SELECT ... FOR UPDATE}: a refresh token is single-use, so two refreshes must never
     * run at once for one row. Only has that effect inside a transaction.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select t from OAuthConnectionToken t where t.connectionId = :id")
    Optional<OAuthConnectionToken> findForUpdate(@Param("id") UUID connectionId);

    List<OAuthConnectionToken> findAllByConnectionIdIn(Collection<UUID> connectionIds);

    List<OAuthConnectionToken> findAllByProviderAndGrantKindAndExternalUserId(
            String provider, String grantKind, String externalUserId);

    List<OAuthConnectionToken> findAllByProviderAndGrantKindAndExternalAccountId(
            String provider, String grantKind, String externalAccountId);

    @Modifying
    @Transactional
    @Query("delete from OAuthConnectionToken t where t.connectionId = :id")
    int deleteByConnectionId(@Param("id") UUID connectionId);
}
