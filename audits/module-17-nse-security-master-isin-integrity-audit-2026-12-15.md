# Module 17 — NSE Security Master ISIN Integrity and Equity Eligibility Audit

**Date:** 2026-12-15  
**Base:** `4313da2ad03727181c55d103b833dccceba0c4b6`  
**Scope:** Audit the NSE security-master builder, persisted-snapshot validator, current snapshot, and tests as the NSE-side identity anchor required by Module 16.  
**Disposition:** Audit only. No application code, security-master data, BSE mappings, scanner rules, scores, thresholds, liquidity/delivery criteria, tiers, or trade rules changed. No live exchange requests were made.

## Executive finding

The checked-in NSE security-master snapshot currently has complete, syntactically valid, unique ISINs across all 3,024 records. This is a good current-data result. However, the builder and runtime validator do not enforce those ISIN guarantees: they accept empty or malformed ISIN strings and do not reject duplicate ISINs. The current snapshot therefore passes a data inspection that the ingestion/validation contract itself does not guarantee. Equity series eligibility is also not explicitly defined beyond the broad `EQUITY` classification.

## Verified current snapshot

File: `data/inputs/nse_security_master.json`

- Snapshot timestamp: `2026-12-13T05:42:43.513Z`.
- Total records: **3,024**.
- Category counts: **2,648 EQUITY**, **368 ETF**, **3 REIT**, **5 INVIT**.
- All 3,024 records currently have a non-empty ISIN matching `^IN[A-Z0-9]{10}$`.
- No duplicate ISIN was found in the current snapshot.
- No malformed symbol was found.
- Equity series distribution: **2,428 EQ**, **187 BE**, **33 BZ**.
- All **368 ETF** records currently have an empty `companyName`; equity, REIT and InvIT names are populated in the inspected snapshot.

These are observations of the checked-in snapshot only, not proof that future NSE downloads will preserve the same quality.

## Implementation findings

1. `server/nseSecurityMaster.ts:81-98` requires an equity symbol and series, but reads ISIN without checking presence or format. An empty or malformed ISIN can enter a newly built snapshot.
2. `server/nseSecurityMaster.ts:45-69` does the same for ETF/REIT/InvIT rows: symbol is checked, but ISIN is not required or validated.
3. `validateNseSecurityMasterSnapshot()` checks that `isin` is a string (`server/nseSecurityMaster.ts:160-183`), but does not require a non-empty 12-character Indian ISIN, validate its checksum/format, or ensure uniqueness across the complete snapshot.
4. Duplicate symbols are checked within each instrument type, but duplicate ISIN assignments across different symbols or categories are not checked. The current snapshot has no such collision; the validator would not detect one.
5. Equity records are accepted for every non-empty series. The current snapshot includes EQ, BE and BZ. There is no explicit eligibility policy in this module that distinguishes normal EQ-series candidates from BE/BZ records for identity resolution. This audit does not decide which series the scanner should include.
6. The persisted snapshot validator checks `companyName` is a string but does not require it to be non-empty. The current snapshot has all 368 ETF company names blank. This should remain a missing metadata state, not be filled using name similarity or guessed labels.
7. Existing tests cover duplicate symbols, series conflicts, snapshot freshness, category counts and malformed symbols. They do not cover empty/malformed ISIN, duplicate ISIN, cross-category ISIN collision, invalid ISIN on persisted snapshots, or the explicit eligible-series policy.

## Risk and impact

- Module 16's exact ISIN matching is only as reliable as the NSE identity record supplied to it. Current data is clean, but the builder/validator can admit invalid identity anchors later.
- Duplicate ISINs could cause one security's BSE code or filing evidence to be associated with another symbol unless the identity layer rejects ambiguous NSE records.
- BE/BZ inclusion must be an explicit policy decision; silently treating every `EQUITY` record as equally eligible could expand the identity universe beyond the intended scanner universe.
- Missing ETF company names are not themselves proof of wrong ISIN, but name-based fallback must not compensate for missing names.

## Required remediation contract (not implemented)

1. Require every security-master record used for identity resolution to have an ISIN matching the official Indian ISIN structure; reject missing or malformed values at build time and persisted-snapshot validation.
2. Validate ISIN check digit where a reliable deterministic implementation is available; otherwise explicitly label format-only validation and do not call it checksum-verified.
3. Reject duplicate ISINs across the full snapshot unless an explicitly documented same-security alias rule is proven from official source data. Do not auto-merge.
4. Define the eligible NSE instrument/series policy explicitly for BSE identity resolution. Preserve series and instrument type in every identity result; do not silently broaden eligibility.
5. Preserve blank company names as missing metadata. Require exact ISIN for cross-exchange matching; company-name similarity must never replace it.
6. Add deterministic offline tests for blank ISIN, malformed ISIN, duplicate ISIN within equity, cross-category duplicate ISIN, invalid persisted snapshot, and each accepted/rejected series policy case.
7. Produce an audit summary for the full downloaded snapshot: records by type/series, missing/invalid ISIN, duplicate ISIN, missing legal name, and rejected/ineligible records.

## Acceptance criteria

- No identity resolver can receive an NSE security-master record with missing or malformed ISIN as a verified identity.
- Ambiguous duplicate ISINs fail closed and remain visible for review.
- Eligible instrument/series policy is explicit and tested; no implicit change to scanner selection rules.
- Current valid snapshot remains readable; no valid data is silently dropped.
- Tests are offline/deterministic and do not depend on live NSE availability.
- No scanner rules, scores, thresholds, liquidity/delivery requirements, tiers, or trade rules change.

## Audit result

**PARTIAL PASS — current snapshot ISIN data is clean (3,024/3,024 valid-format, unique ISINs), but the ingestion and persisted-snapshot validators do not enforce the identity guarantees required by Module 16.** The next safe step is to harden and test the NSE identity contract before wiring it into BSE mapping resolution. Keep the current snapshot unchanged until a separately reviewed implementation is approved.
