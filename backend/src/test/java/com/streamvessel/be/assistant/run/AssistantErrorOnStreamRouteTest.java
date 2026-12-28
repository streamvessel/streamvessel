package com.streamvessel.be.assistant.run;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.assistant.aiservice.AssistantErrorAdvice;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/**
 * The web app asks the agent route for {@code text/event-stream}. A refusal before the stream starts
 * must still reach it as its own status with a JSON body, not as a 500 from content negotiation.
 */
class AssistantErrorOnStreamRouteTest {

    @RestController
    static class RefusingStreamController {

        @PostMapping(path = "/busy", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
        SseEmitter busy() {
            throw new AssistantBusyException(AssistantBusyException.RETRY_AFTER);
        }

        @PostMapping(path = "/missing", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
        SseEmitter missing() {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Connection not found");
        }
    }

    private final MockMvc mvc = MockMvcBuilders.standaloneSetup(new RefusingStreamController())
            .setControllerAdvice(new AssistantErrorAdvice())
            .build();

    @Test
    void aRefusalAsked429ForAStreamIsAJson429() throws Exception {
        mvc.perform(post("/busy").accept(MediaType.TEXT_EVENT_STREAM))
                .andExpect(status().isTooManyRequests())
                .andExpect(header().string("Retry-After", "10"))
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
                .andExpect(jsonPath("$.errorCode").value("AssistantBusy"));
    }

    @Test
    void aMissingConnectionAskedForAStreamIsAJson404() throws Exception {
        mvc.perform(post("/missing").accept(MediaType.TEXT_EVENT_STREAM))
                .andExpect(status().isNotFound())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON));
    }
}
