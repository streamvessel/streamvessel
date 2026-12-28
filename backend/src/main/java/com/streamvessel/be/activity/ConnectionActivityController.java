package com.streamvessel.be.activity;

import com.streamvessel.be.activity.dto.ConnectionActivityPageDto;
import com.streamvessel.be.service.AuthService;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** A connection's activity, for its owner. Behind no switch: it holds the record of every purge. */
@RestController
@RequestMapping("/api/s3/activity")
@RequiredArgsConstructor
public class ConnectionActivityController {

    private final AuthService authService;
    private final ConnectionActivityService connectionActivityService;

    @GetMapping
    public ConnectionActivityPageDto connectionActivity(
            @RequestParam UUID connectionId,
            @RequestParam(required = false) Long before,
            @RequestParam(required = false) Integer limit) {
        return connectionActivityService.page(authService.getUser().getId(), connectionId, before, limit);
    }
}
