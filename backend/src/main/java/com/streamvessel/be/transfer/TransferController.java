package com.streamvessel.be.transfer;

import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.transfer.dto.CreateTransferRequest;
import com.streamvessel.be.transfer.dto.TransferDto;
import com.streamvessel.be.transfer.dto.TransferJobObjectPage;
import jakarta.validation.Valid;
import java.util.List;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/s3/transfers")
@RequiredArgsConstructor
public class TransferController {

    /** A larger page is refused with 400, not silently narrowed. */
    private static final int MAX_PAGE_SIZE = 500;

    private final AuthService authService;
    private final TransferService transferService;

    /** 202: the job is queued, not done. Nothing has moved when this returns. */
    @PostMapping
    public ResponseEntity<TransferDto> create(@RequestBody @Valid CreateTransferRequest request) {
        TransferJob job = transferService.create(authService.getUser().getId(), request);
        return ResponseEntity.status(HttpStatus.ACCEPTED).body(TransferDto.from(job));
    }

    @GetMapping
    public List<TransferDto> list() {
        return transferService.list(authService.getUser().getId()).stream()
                .map(TransferDto::from)
                .toList();
    }

    @GetMapping("/{id}")
    public TransferDto get(@PathVariable UUID id) {
        return TransferDto.from(transferService.get(authService.getUser().getId(), id));
    }

    @PostMapping("/{id}/cancel")
    public ResponseEntity<TransferDto> cancel(@PathVariable UUID id) {
        TransferJob job = transferService.cancel(authService.getUser().getId(), id);
        return ResponseEntity.status(HttpStatus.ACCEPTED).body(TransferDto.from(job));
    }

    /** Most recently finished first, so a running job shows its latest failures at the top. */
    @GetMapping("/{id}/objects")
    public TransferJobObjectPage listObjects(
            @PathVariable UUID id,
            @RequestParam(required = false) TransferObjectOutcome outcome,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "100") int size) {
        if (size < 1 || size > MAX_PAGE_SIZE) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "size must be between 1 and " + MAX_PAGE_SIZE);
        }
        Pageable pageable =
                PageRequest.of(Math.max(page, 0), size, Sort.by(Sort.Order.desc("finishedAt"), Sort.Order.asc("id")));
        return TransferJobObjectPage.from(
                transferService.listObjects(authService.getUser().getId(), id, outcome, pageable));
    }
}
