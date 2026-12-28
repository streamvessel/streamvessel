package com.streamvessel.be.ee.provider.signer;

import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

public interface SigningKeyRepository extends JpaRepository<SigningKey, String> {

    List<SigningKey> findAllByOrderByGenerationAsc();

    /** How many rows went: 0 when another instance deleted it first. */
    @Modifying
    @Transactional
    @Query("delete from SigningKey signingKey where signingKey.keyId = :keyId")
    int deleteByKeyId(@Param("keyId") String keyId);
}
