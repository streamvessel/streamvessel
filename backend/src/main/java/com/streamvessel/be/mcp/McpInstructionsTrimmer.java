package com.streamvessel.be.mcp;

import com.streamvessel.be.feature.FeatureSwitch;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.springframework.ai.mcp.server.common.autoconfigure.properties.McpServerProperties;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.context.EnvironmentAware;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

/**
 * Drops each sentence of the MCP server's instructions that names a tool a switch has left out, so
 * a client is never told about a tool it cannot call. Each switch is read through
 * {@link FeatureSwitch}, as {@code ConditionalOnSwitch} reads it to leave the tools out.
 */
@Component
class McpInstructionsTrimmer implements BeanPostProcessor, EnvironmentAware {

    /** The tools a sentence names when it is about a switch's feature. */
    private static final Map<FeatureSwitch, List<String>> SWITCHED_TOOLS = Map.of(
            FeatureSwitch.MAINTENANCE, List.of("check_bucket_exposure", "measure_bucket"),
            FeatureSwitch.AUTOMATIONS, List.of("list_automations"));

    /** A sentence ends at a full stop followed by a space and the next sentence's first letter. */
    private static final Pattern SENTENCE_END = Pattern.compile("(?<=\\.) (?=[A-Za-z])");

    private Environment environment;

    @Override
    public void setEnvironment(Environment environment) {
        this.environment = environment;
    }

    @Override
    public Object postProcessBeforeInitialization(Object bean, String beanName) {
        if (bean instanceof McpServerProperties properties && properties.getInstructions() != null) {
            List<String> switchedOffTools = SWITCHED_TOOLS.entrySet().stream()
                    .filter(switched -> !switched.getKey().isOn(environment))
                    .flatMap(switched -> switched.getValue().stream())
                    .toList();
            properties.setInstructions(withoutSentencesNaming(properties.getInstructions(), switchedOffTools));
        }
        return bean;
    }

    static String withoutSentencesNaming(String instructions, List<String> tools) {
        if (tools.isEmpty()) {
            return instructions;
        }
        List<Pattern> named = tools.stream()
                .map(tool -> Pattern.compile("\\b" + Pattern.quote(tool) + "\\b"))
                .toList();
        return Arrays.stream(SENTENCE_END.split(instructions))
                .filter(sentence ->
                        named.stream().noneMatch(tool -> tool.matcher(sentence).find()))
                .collect(Collectors.joining(" "));
    }
}
