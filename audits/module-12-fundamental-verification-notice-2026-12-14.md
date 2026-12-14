# Module 12 — Fundamental verification notice evidence integrity (2026-12-14)

## Finding
The Fundamental Audit table's single-symbol save action previously displayed a hard-coded success notice claiming verification across Screener.in Secondary, BSE Official Filing, and NSE XBRL whenever the API returned `saved: true`. The endpoint's `saved` flag only indicates that a returned record was persisted; it does not assert that all three named sources had filing evidence. The API also returns an `auditEntry` containing source list, NSE XBRL count/latest filing date, and BSE filing verification status.

## Fix
- Replace the hard-coded source-wide verification claim with a notice derived from the returned `auditEntry`.
- Explicitly state source evidence as confirmed/not confirmed, and label BSE Official Filing verified only when `bseFilingVerified === true`.
- Add deterministic unit tests for full evidence and absent/partial evidence.
- No scanner selection, fundamental thresholds, scoring, or trading rules changed.

## Validation
Pending exact PR-head CI, focused test and frozen replay, then exact-main CI after merge. This code-level evidence mapping does not validate live upstream NSE/BSE endpoints or Google AI Studio runtime.
