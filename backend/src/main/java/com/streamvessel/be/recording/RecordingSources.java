package com.streamvessel.be.recording;

import com.streamvessel.be.repository.entity.Connector;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Predicate;
import org.springframework.stereotype.Component;

/** Every {@link RecordingSource} bean, by connector. */
@Component
public class RecordingSources {

    private final Map<Connector, RecordingSource> byConnector = new EnumMap<>(Connector.class);

    public RecordingSources(List<RecordingSource> sources) {
        for (RecordingSource source : sources) {
            if (byConnector.put(source.connector(), source) != null) {
                throw new IllegalStateException("Two recording sources for " + source.connector());
            }
        }
    }

    public Optional<RecordingSource> find(Connector connector) {
        return Optional.ofNullable(byConnector.get(connector));
    }

    /** The wire names of the providers this process can run rules for, of those switched on. */
    public List<String> configuredProviders(Predicate<Connector> switchedOn) {
        return byConnector.values().stream()
                .filter(source -> source.configured() && switchedOn.test(source.connector()))
                .map(s -> s.connector().wireName())
                .toList();
    }

    /** Of {@code providers}, those whose company connections this process may use. */
    public List<String> companyProviders(List<String> providers) {
        return byConnector.values().stream()
                .filter(RecordingSource::offersCompanies)
                .map(s -> s.connector().wireName())
                .filter(providers::contains)
                .toList();
    }

    public RecordingSource require(Connector connector) {
        return find(connector).orElseThrow(() -> new IllegalStateException("No recording source for " + connector));
    }
}
