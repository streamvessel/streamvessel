package com.streamvessel.be.controller;

import com.streamvessel.be.controller.dto.settings.AccountDto;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.UserService;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/users")
@RequiredArgsConstructor
public class UserController {

    private final AuthService authService;
    private final UserService userService;

    @GetMapping("/me")
    public AccountDto getUserData() {
        User user = authService.getUser();
        return userService.getAccountData(user);
    }

    @PostMapping("/me")
    public ResponseEntity<?> updateUserData(@RequestBody AccountDto accountDto) {
        User user = authService.getUser();
        userService.updateAccountData(user, accountDto);
        return ResponseEntity.status(HttpStatus.NO_CONTENT).build();
    }

    @GetMapping("me/registration")
    public Map<String, Boolean> auth() {
        User user = authService.getUser();
        if (userService.getRegistrationCompleted(user)) {
            return Map.of("status", true);
        }
        return Map.of("status", false);
    }
}
