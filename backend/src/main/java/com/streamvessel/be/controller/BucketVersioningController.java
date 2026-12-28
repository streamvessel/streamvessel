package com.streamvessel.be.controller;

import com.streamvessel.be.controller.dto.BucketVersioningChangeDto;
import com.streamvessel.be.controller.dto.BucketVersioningDto;
import com.streamvessel.be.controller.dto.BucketVersioningRequest;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.versioning.BucketVersioningService;
import jakarta.validation.Valid;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** A bucket's versioning, on one of the caller's connections. */
@RestController
@RequestMapping("/api/s3/connections")
@RequiredArgsConstructor
public class BucketVersioningController {

    private final AuthService authService;
    private final ConnectionShareService connectionShareService;
    private final BucketVersioningService bucketVersioningService;

    /** Owner or share recipient, like {@code GET /cors}; the facts beside the status are the owner's. */
    @GetMapping("/{connectionId}/versioning")
    public BucketVersioningDto getVersioning(@PathVariable UUID connectionId, @RequestParam String bucket) {
        var user = authService.getUser();
        return bucketVersioningService.describe(connectionShareService.resolveAccess(user, connectionId), bucket);
    }

    /** Owner-only; see {@link BucketVersioningService#change}. */
    @PostMapping("/{connectionId}/versioning")
    public BucketVersioningChangeDto setVersioning(
            @PathVariable UUID connectionId,
            @RequestParam String bucket,
            @Valid @RequestBody BucketVersioningRequest request) {
        var user = authService.getUser();
        return bucketVersioningService.change(user.getId(), connectionId, bucket, request);
    }
}
