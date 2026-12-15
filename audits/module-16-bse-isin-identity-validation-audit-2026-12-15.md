# Module 16 — BSE Scrip Code ↔ NSE ISIN Identity Validation Audit

**Date:** 2026-12-15  
**Base:** `d7de63206d8f67383a1177b85c4a24c782973017`  
**Scope:** Trace the current NSE security-master identity and BSE scrip-code resolution path before implementing identity validation.  
**Disposition:** Audit only. No application code, stored mappings, scanner rules, scores, thresholds, liquidity/delivery criteria, tiers, or trade rules changed.

## Executive finding

The repository already has an NSE security master containing an ISIN per security (3,024 records in the current `data/inputs/nse_security_master.json` snapshot). However, the BSE mapping and resolver still operate on symbol/code strings. The ISIN identity is not carried through the BSE lookup, persisted mapping, or BSE response validation path. Therefore, the presence of an NSE ISIN in the security master does not currently prove that a stored or dynamically resolved BSE code belongs to the same issuer/security.

## Verified repository facts

1. `data/research/bse_scrip_map.json` is a flat `symbol -> six-digit code` object. Current snapshot: **551 symbol keys, 549 unique BSE codes**.
2. Two code-collision groups exist:
   - `500877`: `APOLLOTYRE`, `APOLLO`
   - `532366`: `PNBGILTS`, `PNB`
   These are review flags, not proof of incorrect mapping. They must be resolved using official issuer identity and ISIN evidence; aliases or historical/security-class relationships must not be assumed.
3. `data/inputs/nse_security_master.json` contains fields including `symbol`, `companyName`, `series`, `isin`, and `instrumentType`. The inspected snapshot contains 3,024 records.
4. `loadBseScripMap()` reads the flat map and validates only that it is a plain object of string values. It does not validate six-digit format, symbol-to-ISIN binding, issuer name, or duplicate code collisions.
5. `saveBseScripCode(sym, code)` persists any non-empty symbol/code pair. It does not check format, NSE identity, ISIN, company name, provenance, or conflicting assignments.
6. `resolveBseScripCode(sym, hintCode?)` accepts any six-digit `hintCode`, persists it, and returns it immediately. A cached map entry is also returned without identity verification.
7. The PeerSmartSearch resolver accepts a result when a nearby HTML slice contains the requested symbol text. If no such match is found, it falls back to the first six-digit `liclick` code in the response and persists it without issuer/ISIN validation.
8. `fetchBseOfficialData()` can also receive `options.scripCode`; this path bypasses `resolveBseScripCode`. The subsequent BSE endpoints are queried by code, but the inspected flow does not compare the returned issuer identity/ISIN against the NSE security-master record before treating the response as belonging to the requested symbol.
9. BSE result/quote evidence flags concern returned filing/quote fields; they are not a substitute for proving that the BSE code belongs to the requested NSE ISIN.
10. No live BSE request or external identity assertion was made as part of this audit.

## Risk and impact

- A syntactically valid six-digit code can be assigned to the wrong symbol through a hint or the first-result fallback.
- A stale or colliding cached mapping can be trusted indefinitely because the cache has no identity/provenance contract.
- A BSE filing or quote fetched for the wrong issuer could be attached to the requested symbol and contaminate fundamental data, even if the filing itself is genuine.
- The two duplicate-code groups require official evidence; automatically deleting one alias would be unsafe.
- A BSE response containing EPS/period evidence does not establish issuer identity or completeness of quarterly P&L metrics.

## Required remediation contract

1. Resolve the NSE symbol to exactly one eligible NSE equity security-master record; require a valid ISIN and preserve legal company name, series, and instrument type.
2. Resolve the BSE security using an authoritative BSE listing/security record. Require an exact ISIN match to the NSE record before accepting the BSE code. Name similarity or symbol text alone is insufficient.
3. Persist a structured mapping record containing at least NSE symbol, ISIN, BSE scrip code, BSE legal name, mapping source/official reference, fetched/verified timestamp, verification status, and any alias relationship. Do not silently migrate unverified legacy string mappings to verified status.
4. Treat legacy mappings, user hints, search suggestions, and caller-supplied `options.scripCode` as candidates only. All must pass the same identity check before use or persistence.
5. Remove the first-six-digit fallback. If no exact identity match is available, return an explicit unresolved/unverified state and do not fetch/attach BSE fundamentals under that symbol.
6. Quarantine duplicate BSE codes and conflicting symbol/ISIN assignments until official evidence establishes whether they are legitimate aliases for the same ISIN or distinct securities.
7. Validate identity again on the BSE response where issuer identity/ISIN is available. If the endpoint does not expose enough identity to verify, retain the mapping verification evidence and label the response identity limitation explicitly; do not overstate response-level verification.
8. Add deterministic offline fixtures/tests for exact ISIN match, wrong ISIN, same-name/different-ISIN, duplicate code, alias/same-ISIN, invalid hint, stale cached mapping, first-result search mismatch, absent security-master record, non-equity instrument, and direct `options.scripCode` bypass.
9. Produce a mapping coverage report with counts for verified, unresolved, conflicting, stale, and quarantined mappings. Do not start bulk BSE quarterly collection for unverified mappings.

## Safe implementation sequence

- **16A:** Define typed identity/mapping contract and status semantics; no network assumptions.
- **16B:** Build offline validator against the NSE security master and current mapping snapshot; report every mapping without auto-correcting it.
- **16C:** Add authoritative BSE identity source and exact ISIN resolution with fixtures.
- **16D:** Route hints, cached codes, search results, and direct code arguments through one validator; remove unsafe fallback.
- **16E:** Run complete 551-entry reconciliation, review duplicate groups, and only then enable verified BSE collection.

## Acceptance criteria

- No BSE code can be returned as verified solely because it has six digits, matches a symbol string, appears first in search results, or was supplied by a caller.
- Every verified mapping has an exact NSE ISIN ↔ BSE security identity match and traceable evidence.
- Unresolved/conflicting mappings fail closed and remain visible as such.
- All tests are offline/deterministic; no scanner selection logic or thresholds change.
- Existing fundamental evidence gates remain strict; no missing or unverified BSE data is promoted to positive evidence.

## Audit result

**FAIL — identity validation is not implemented end-to-end.** The existing NSE security master provides the necessary NSE-side ISIN anchor, but current BSE mapping/resolution does not bind to it. Proceed with the staged remediation above; do not bulk-fetch BSE fundamentals until reconciliation is complete.
