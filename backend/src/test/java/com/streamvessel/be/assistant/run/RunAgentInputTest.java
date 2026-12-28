package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

/** What CopilotKit's HttpAgent sends is read, whatever else it carries. */
class RunAgentInputTest {

    @Test
    void keysAClientAddsAreIgnoredEvenByAStrictMapper() {
        JsonMapper strict = JsonMapper.builder()
                .enable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
                .build();

        RunAgentInput input = strict.readValue("""
                {"threadId":"t","runId":"r","protocolVersion":"1.0","state":{},"context":[],
                 "tools":[{"name":"confirm_change","description":"x"}],
                 "messages":[{"id":"m","role":"user","content":"hi"}],
                 "forwardedProps":{"__copilotkitRequestId":"abc",
                   "explorer":{"connectionId":"11111111-1111-1111-1111-111111111111","bucket":"b","extra":1}}}""", RunAgentInput.class);

        assertThat(input.forwardedProps().explorer().bucket()).isEqualTo("b");
        assertThat(input.forwardedProps().aiServiceId()).isNull();
    }
}
