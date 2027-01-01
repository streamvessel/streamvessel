package com.streamvessel.be.assistant.permission;

import com.streamvessel.be.assistant.aiservice.AiServiceRepository;
import com.streamvessel.be.assistant.permission.dto.BucketPermissionDto;
import com.streamvessel.be.assistant.permission.dto.BucketPermissionRequest;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.share.ConnectionShareService;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

/** The buckets the assistant may read, per AI service. Set from a card or settings, never by a tool result. */
@Service
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
@RequiredArgsConstructor
public class BucketPermissionService {

    private final BucketPermissionRepository repository;
    private final AiServiceRepository aiServices;
    private final ConnectionShareService connectionShareService;

    @Transactional(readOnly = true)
    public List<BucketPermissionDto> list(Long userId) {
        return repository.findByUserIdOrderByCreatedAtAsc(userId).stream()
                .map(BucketPermissionDto::of)
                .toList();
    }

    @Transactional
    public BucketPermissionDto allow(User user, BucketPermissionRequest request) {
        aiServices
                .findByIdAndUserId(request.aiServiceId(), user.getId())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "AI service not found"));
        connectionShareService.resolveAccess(user, request.connectionId());
        return BucketPermissionDto.of(
                allowReading(user, request.aiServiceId(), request.connectionId(), request.bucket()));
    }

    /** Nothing is kept per chat, so open chats see this at their next call. */
    @Transactional
    public void delete(Long userId, UUID id) {
        repository.delete(repository
                .findByIdAndUserId(id, userId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Bucket permission not found")));
    }

    /** False as well once the user no longer reaches the connection. */
    @Transactional(readOnly = true)
    public boolean mayRead(User user, UUID aiServiceId, UUID connectionId, String bucket) {
        if (aiServiceId == null || connectionId == null || bucket == null) {
            return false;
        }
        return repository
                        .findByUserIdAndAiServiceIdAndConnectionIdAndBucket(
                                user.getId(), aiServiceId, connectionId, bucket)
                        .isPresent()
                && connectionShareService.findAccess(user, connectionId).isPresent();
    }

    /** For an AI service the run already resolved as the user's. */
    @Transactional
    public BucketPermission allowReading(User user, UUID aiServiceId, UUID connectionId, String bucket) {
        return repository
                .findByUserIdAndAiServiceIdAndConnectionIdAndBucket(user.getId(), aiServiceId, connectionId, bucket)
                .orElseGet(() -> {
                    BucketPermission row = new BucketPermission();
                    row.setUserId(user.getId());
                    row.setAiServiceId(aiServiceId);
                    row.setConnectionId(connectionId);
                    row.setBucket(bucket);
                    row.setFilePermissions(BucketPermission.READING);
                    row.setCreatedAt(Instant.now());
                    return repository.save(row);
                });
    }

    @Transactional
    public void forgetAiService(Long userId, UUID aiServiceId) {
        repository.deleteByUserIdAndAiServiceId(userId, aiServiceId);
    }
}
