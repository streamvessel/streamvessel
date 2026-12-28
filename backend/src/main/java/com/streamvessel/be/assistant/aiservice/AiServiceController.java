package com.streamvessel.be.assistant.aiservice;

import com.streamvessel.be.assistant.aiservice.dto.AiServiceDto;
import com.streamvessel.be.assistant.aiservice.dto.AiServiceRequest;
import com.streamvessel.be.assistant.aiservice.dto.AiServiceTestResult;
import com.streamvessel.be.assistant.aiservice.dto.ModelList;
import com.streamvessel.be.assistant.aiservice.dto.ModelListRequest;
import com.streamvessel.be.assistant.run.RunGate;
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
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** The signed-in user's AI services. */
@RestController
@RequestMapping("/api/assistant/ai-services")
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
@RequiredArgsConstructor
public class AiServiceController {

    private final AuthService authService;
    private final AiServiceService aiServiceService;
    private final ModelSource modelSource;
    private final RunGate gate;
    private final AiServiceHttp http;

    @GetMapping
    public List<AiServiceDto> list() {
        return aiServiceService.list(authService.getUser().getId());
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public AiServiceDto create(@Valid @RequestBody AiServiceRequest request) {
        return aiServiceService.create(authService.getUser().getId(), request);
    }

    @PutMapping("/{id}")
    public AiServiceDto update(@PathVariable UUID id, @Valid @RequestBody AiServiceRequest request) {
        return aiServiceService.update(authService.getUser().getId(), id, request);
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID id) {
        aiServiceService.delete(authService.getUser().getId(), id);
    }

    /** One test per user at a time, counted with the runs, so tests cannot hold more calls open than runs can. */
    @PostMapping("/{id}/test")
    public AiServiceTestResult test(@PathVariable UUID id) {
        Long userId = authService.getUser().getId();
        try (RunGate.Slot slot = gate.admitTest(userId)) {
            return aiServiceService.test(userId, id);
        }
    }

    /**
     * The models the AI services form may offer. A POST, because the body may carry a key typed in
     * the form. A place of its own in the gate, apart from the test: a newer list aborts this one's call.
     */
    @PostMapping("/models")
    public ModelList models(@Valid @RequestBody ModelListRequest request) {
        Long userId = authService.getUser().getId();
        Thread caller = Thread.currentThread();
        try (RunGate.Slot slot = gate.admitList(userId, () -> http.cancelCallsOf(caller))) {
            return modelSource.list(userId, request);
        } finally {
            // After the slot is closed, so no newer list can cancel this thread's next request.
            http.forgetCancel(caller);
        }
    }
}
