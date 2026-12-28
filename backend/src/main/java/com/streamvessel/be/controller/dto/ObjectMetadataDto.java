package com.streamvessel.be.controller.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.streamvessel.be.service.storage.ObjectMeta;
import java.util.List;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@NoArgsConstructor
public class ObjectMetadataDto {

    private List<KeyValue<Object>> metadata;
    private List<KeyValue<String>> userMetadata;

    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private String storageClass;

    public ObjectMetadataDto(ObjectMeta objectMetadata) {
        this.metadata = objectMetadata.rawMetadata().entrySet().stream()
                .map(entry -> new KeyValue<>(entry.getKey(), entry.getValue()))
                .toList();
        this.userMetadata = objectMetadata.userMetadata().entrySet().stream()
                .map(entry -> new KeyValue<>(entry.getKey(), entry.getValue()))
                .toList();
        this.storageClass = objectMetadata.storageClass();
    }

    @Data
    public static class KeyValue<T> {
        private String key;
        private T value;

        public KeyValue(String key, T value) {
            this.key = key;
            this.value = value;
        }
    }
}
