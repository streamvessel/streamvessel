package com.streamvessel.be.assistant.versioning;

import com.streamvessel.be.assistant.versioning.dto.OpenVersioningRequest;
import com.streamvessel.be.assistant.versioning.dto.VersioningRequestBody;
import com.streamvessel.be.assistant.versioning.dto.VersioningRequestSent;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.service.AuthService;
import jakarta.validation.Valid;
import java.util.List;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** A recipient asks the owner to turn on versioning; the owner sees and dismisses the requests. */
@RestController
@RequestMapping("/api/assistant/versioning-requests")
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
@RequiredArgsConstructor
public class VersioningRequestController {

    private final AuthService authService;
    private final VersioningRequestService service;

    @PostMapping
    public VersioningRequestSent request(@Valid @RequestBody VersioningRequestBody body) {
        return service.request(authService.getUser(), body);
    }

    @GetMapping
    public List<OpenVersioningRequest> open() {
        return service.open(authService.getUser().getId());
    }

    @PostMapping("/{id}/dismiss")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void dismiss(@PathVariable UUID id) {
        service.dismiss(authService.getUser().getId(), id);
    }
}
