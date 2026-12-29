package com.streamvessel.be.activity;

import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.transaction.annotation.Transactional;

public interface ConnectionActivityRepository extends JpaRepository<ConnectionActivity, Long> {

    List<ConnectionActivity> findByConnectionIdOrderByIdDesc(UUID connectionId, Limit limit);

    List<ConnectionActivity> findByConnectionIdAndIdLessThanOrderByIdDesc(UUID connectionId, Long before, Limit limit);

    @Modifying
    @Transactional
    @Query("delete from ConnectionActivity a where a.connectionId = :connectionId and a.ownerUserId = :ownerUserId")
    void deleteByConnection(Long ownerUserId, UUID connectionId);
}
