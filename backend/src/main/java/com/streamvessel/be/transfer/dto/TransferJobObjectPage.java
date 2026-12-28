package com.streamvessel.be.transfer.dto;

import com.streamvessel.be.transfer.TransferJobObject;
import java.util.List;
import org.springframework.data.domain.Page;

/** A page of {@link TransferJobObjectDto} rows, shaped by hand rather than serializing Spring
 *  Data's {@code Page} directly. */
public record TransferJobObjectPage(
        List<TransferJobObjectDto> content, int page, int size, long totalElements, int totalPages) {

    public static TransferJobObjectPage from(Page<TransferJobObject> page) {
        return new TransferJobObjectPage(
                page.getContent().stream().map(TransferJobObjectDto::from).toList(),
                page.getNumber(),
                page.getSize(),
                page.getTotalElements(),
                page.getTotalPages());
    }
}
