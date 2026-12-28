package com.streamvessel.be.controller.dto;

import java.util.List;
import lombok.Data;

/** The window of part numbers to sign. A body rather than a query parameter so the request stays
 *  symmetric with the completion manifest, which is a body for the same reason. */
@Data
public class PresignPartsRequest {
    private List<Integer> partNumbers;
}
