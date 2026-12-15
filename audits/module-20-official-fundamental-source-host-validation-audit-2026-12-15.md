# Module 20 — Official Fundamental Source Host Validation Audit

**Date:** 2026-12-15  
**Base:** `6cd23915e30a4cd0d9555b0840be86bb7b2128a0`  
**Scope:** Inspect official-source URL validation and the resulting per-metric VERIFIED/PASS/FAIL promotion path in `server/fundamentalAudit.ts`, with its evidence type and existing tests. This is distinct from Module 18's quarterly ingestion contract and Module 19's EPS UI label audit.  
**Disposition:** Audit only. No application code, data, scanner rules, scores, thresholds, liquidity/delivery criteria, tiers, or trade rules changed. No live exchange requests were made.

## Executive finding

The per-metric audit checks that a source label is one of the recognized official labels and that a URL is syntactically valid, but it does not establish that the URL belongs to the corresponding official exchange. `isValidOfficialSourceUrl()` rejects a short list of secondary/proxy domains (Screener, Yahoo and Moneycontrol), while accepting other arbitrary HTTP(S) hosts. An evidence record can therefore claim `NSE XBRL` or `BSE Official Filing`, attach a non-exchange URL and a non-empty free-text filing reference, and satisfy the source/provenance presence checks if the remaining fields are valid.

## Verified implementation findings

1. `isOfficialIndianSourceLabel()` recognizes exact labels `NSE XBRL`, `BSE Official Filing`, and `NSE Official Shareholding XBRL`.
2. `isValidOfficialSourceUrl()` validates HTTP(S), hostname presence, and rejects Screener/Yahoo/Moneycontrol hosts plus the known malformed `/x/x/` pattern. It does not use an allowlist or provider-to-host mapping for NSE and BSE.
3. The metric audit requires a recognized official source label, a URL passing that generic validator, a non-empty `filingReference`, valid period/type/basis/units and a non-empty calculation basis. The filing reference is checked for presence, not for a structured exchange filing identifier or linkage to the URL.
4. Once those checks pass, the numeric value is promoted to PASS or FAIL and counted as verified. `officialSourceVerified` is then derived from `verifiedFieldsCount > 0`; it therefore inherits the URL-host validation weakness.
5. The `FundamentalMetricEvidence` type stores source, URL and free-text filing reference but has no typed provider host, exchange filing ID, document hash, issuer identity/ISIN binding, or URL-to-filing linkage field.
6. Module 18 already documented the ingestion-side limitations (constructed BSE references and missing multi-quarter raw P&L). This module isolates the downstream source-host trust boundary and does not repeat that ingestion audit.

## Data-integrity risk

A malformed or fabricated URL on an unrelated domain could be accepted as official provenance when paired with an official source label and plausible free-text metadata. This can elevate a metric to PASS/FAIL and contribute to an overall VERIFIED state even though the source host has not been shown to be NSE or BSE. This is a provenance-integrity risk, not proof that current production records are fabricated.

## Required remediation contract (not implemented)

1. Bind each official source label to an explicit host allowlist and approved path patterns (NSE XBRL vs BSE filing hosts); reject cross-provider and unrelated hosts.
2. Validate the actual filing/document identifier and require a traceable relationship between the URL and filing reference.
3. Bind filing issuer identity to the resolved NSE security master ISIN / BSE scrip mapping before promotion.
4. Add deterministic negative tests for arbitrary hosts, wrong-exchange hosts, URL shorteners/redirects, malformed paths, and mismatched filing references, alongside valid NSE/BSE fixtures.
5. Preserve secondary data as secondary and keep unsupported evidence BLOCKED. Do not change scanner-selection logic or financial thresholds as part of this remediation.

## Acceptance criteria

- A metric cannot be promoted to official PASS/FAIL solely because its URL is syntactically valid and its source label says NSE/BSE.
- NSE-labelled evidence must resolve to an approved NSE filing host/path; BSE-labelled evidence must resolve to an approved BSE filing host/path.
- Filing identity and issuer identity are traceable and consistent with the mapped security.
- Untrusted or mismatched evidence remains BLOCKED, with no fallback to fabricated values.
- Offline tests cover both valid official fixtures and hostile/mismatched provenance cases.

## Audit result

**PARTIAL PASS — required evidence fields are checked, but the official URL validator does not bind provider labels to official exchange hosts, and filing references are free-text presence checks.** Treat official provenance as incompletely constrained until the host and filing identity checks are enforced. This audit makes no code changes.
