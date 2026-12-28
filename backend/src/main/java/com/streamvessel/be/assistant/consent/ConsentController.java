package com.streamvessel.be.assistant.consent;

import com.streamvessel.be.assistant.consent.dto.ConsentDto;
import com.streamvessel.be.assistant.consent.dto.ConsentRequest;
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
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/assistant/consents")
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
@RequiredArgsConstructor
public class ConsentController {

    private final AuthService authService;
    private final ConsentService consentService;

    @GetMapping
    public List<ConsentDto> list() {
        return consentService.list(authService.getUser().getId());
    }

    @PostMapping
    public ConsentDto create(@Valid @RequestBody ConsentRequest request) {
        return consentService.create(authService.getUser(), request);
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID id) {
        consentService.delete(authService.getUser().getId(), id);
    }
}
