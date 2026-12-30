package com.streamvessel.be.assistant.permission;

import com.streamvessel.be.assistant.permission.dto.BucketPermissionDto;
import com.streamvessel.be.assistant.permission.dto.BucketPermissionRequest;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.service.AuthService;
import jakarta.validation.Valid;
import java.util.List;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** The buckets the assistant may read, for settings. */
@RestController
@RequestMapping("/api/assistant/bucket-permissions")
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
@RequiredArgsConstructor
public class BucketPermissionController {

    private final AuthService authService;
    private final BucketPermissionService service;

    @GetMapping
    public List<BucketPermissionDto> list() {
        return service.list(authService.getUser().getId());
    }

    /** Lets the assistant read the bucket; the same row again if it already may. */
    @PutMapping
    public BucketPermissionDto allow(@Valid @RequestBody BucketPermissionRequest request) {
        return service.allow(authService.getUser(), request);
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID id) {
        service.delete(authService.getUser().getId(), id);
    }
}
