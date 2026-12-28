package com.streamvessel.be.controller.dto;

import com.streamvessel.be.service.model.RelayedObject;
import java.util.List;
import lombok.Data;

/** The objects to relay, from the source bucket the query names to the destination bucket it names. */
@Data
public class RelayLinksBatchRequest {
    private List<RelayedObject> objects;
}
