package com.streamvessel.be.repository;

import com.streamvessel.be.repository.entity.CredentialMode;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

public interface S3ConnectionRepository extends JpaRepository<S3ConnectionEntity, UUID> {

    Optional<S3ConnectionEntity> findByIdAndUserId(UUID connectionId, Long userId);

    List<S3ConnectionEntity> findAllByUserId(Long userId);

    void deleteByIdAndUserId(UUID connectionId, Long userId);

    Optional<S3ConnectionEntity> findByUserIdAndCredentialModeAndIdentityIssuer(
            Long userId, CredentialMode credentialMode, String identityIssuer);

    Optional<S3ConnectionEntity> findFirstByUserIdAndCredentialModeOrderByIdentityIssuer(
            Long userId, CredentialMode credentialMode);

    /**
     * Records the region {@code bucket} answered to, merged into {@code region_hints} in one
     * statement so concurrent learns for other buckets are kept, and only while the row still
     * names the endpoint and access key it was learned on: a request still running on the old
     * ones must not write their region onto another account. The caller owns the transaction;
     * see {@code ConnectionRegionHints}.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    @Modifying
    @Query(nativeQuery = true, value = """
            UPDATE s3_connections
            SET region_hints = jsonb_set(
                    COALESCE(region_hints, CAST('{}' AS jsonb)),
                    '{buckets}',
                    COALESCE(region_hints -> 'buckets', CAST('{}' AS jsonb))
                            || jsonb_build_object(CAST(:bucket AS text), CAST(:region AS text)))
            WHERE id = :id
              AND service_endpoint IS NOT DISTINCT FROM CAST(:endpoint AS text)
              AND access_key IS NOT DISTINCT FROM CAST(:accessKey AS text)""")
    int learnBucketRegion(
            @Param("id") UUID id,
            @Param("endpoint") String endpoint,
            @Param("accessKey") String accessKey,
            @Param("bucket") String bucket,
            @Param("region") String region);

    /** Records the region the connection's bucket-less calls ({@code ListBuckets}) answered to; see {@link #learnBucketRegion}. */
    @Transactional(propagation = Propagation.MANDATORY)
    @Modifying
    @Query(nativeQuery = true, value = """
            UPDATE s3_connections
            SET region_hints = jsonb_set(
                    COALESCE(region_hints, CAST('{}' AS jsonb)), '{service}', to_jsonb(CAST(:region AS text)))
            WHERE id = :id
              AND service_endpoint IS NOT DISTINCT FROM CAST(:endpoint AS text)
              AND access_key IS NOT DISTINCT FROM CAST(:accessKey AS text)""")
    int learnServiceRegion(
            @Param("id") UUID id,
            @Param("endpoint") String endpoint,
            @Param("accessKey") String accessKey,
            @Param("region") String region);

    /** Bounds how long the rest of this transaction waits for a row lock (PostgreSQL). */
    @Transactional(propagation = Propagation.MANDATORY)
    @Modifying
    @Query(nativeQuery = true, value = "SET LOCAL lock_timeout = '1s'")
    void boundLockWait();

    /** Marks the connection CORS-enabled without rewriting the rest of a row someone may be editing. */
    @Transactional
    @Modifying
    @Query("UPDATE S3ConnectionEntity c SET c.corsAllowed = true WHERE c.id = :id")
    int allowCors(@Param("id") UUID id);

    /** Forgets every learned region: another endpoint or account answers in regions of its own. */
    @Transactional
    @Modifying
    @Query(nativeQuery = true, value = "UPDATE s3_connections SET region_hints = NULL WHERE id = :id")
    int clearRegionHints(@Param("id") UUID id);
}
