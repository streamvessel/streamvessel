package com.streamvessel.be.security.identity;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface UserIdentityRepository extends JpaRepository<UserIdentity, UUID> {

    Optional<UserIdentity> findByIssuerAndSubject(String issuer, String subject);

    /** The user's identity at one issuer; an account is created per identity, so there is one at most. */
    Optional<UserIdentity> findByUserIdAndIssuer(Long userId, String issuer);

    @Query("select i.subject from UserIdentity i where i.issuer = :issuer")
    List<String> findSubjectsByIssuer(@Param("issuer") String issuer);

    /** A bulk delete, so a row another sign-in already removed is not an error. */
    @Modifying
    @Query("delete from UserIdentity i where i.id = :id")
    int deleteRow(@Param("id") UUID id);
}
