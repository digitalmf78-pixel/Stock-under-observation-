# Module 15 — BSE scrip identity and mapping integrity audit (2026-12-15)

## Scope and constraints
Audit the BSE symbol-to-scrip-code mapping and resolver used by the fundamentals pipeline. The purpose is to determine whether a stock symbol can be associated with the wrong BSE issuer before official financial data is fetched.

This is a source/data audit only. No application code, mapping data, UI, scanner selection, scores, thresholds, liquidity, delivery, tier, or trade rules were changed. No live BSE provider request was made in this audit.

## Findings

### 1. Checked-in BSE map contains duplicate scrip codes
- `data/research/bse_scrip_map.json` contains 551 symbol keys and 549 unique scrip codes.
- Two scrip codes are assigned to multiple symbols:
  - `500877`: `APOLLOTYRE` and `APOLLO`
  - `532366`: `PNBGILTS` and `PNB`
- A duplicate code is not automatically proof of a wrong mapping because aliases can exist, but these entries must be validated against issuer identity and ISIN before the map can be treated as authoritative.
- The current map stores only symbol → six-digit code. It does not retain ISIN, legal issuer name, exchange series, mapping source, validation timestamp, or an explicit alias relationship.

**Disposition: BLOCKER** for treating every map entry as verified issuer identity. In particular, the `PNB` / `PNBGILTS` collision must be resolved using official issuer/ISIN evidence before either mapping is trusted.

### 2. Resolver can persist an unverified first search result
- `resolveBseScripCode()` first tries to match a search-result fragment against the requested symbol.
- If that match does not succeed, it falls back to the first six-digit `liclick(...)` code in the returned HTML and saves that code under the requested symbol.
- That fallback does not validate the returned issuer name, ISIN, or symbol equivalence before persisting the mapping.
- Search ordering can therefore become a persistent mapping error rather than a one-time lookup uncertainty.

**Disposition: BLOCKER** for safe automatic mapping. A non-exact search result must remain unresolved rather than be saved as a verified symbol mapping.

### 3. Caller-supplied hint codes are trusted based only on six-digit shape
- A `hintCode` matching six digits is saved and returned immediately.
- The shape check proves only that the string looks like a BSE scrip code; it does not prove the code belongs to the requested NSE symbol or issuer.
- No ISIN cross-check is performed in this resolver path.

**Disposition: BLOCKER** unless the hint is sourced from a trusted NSE/BSE security-master mapping with an auditable identity match.

### 4. BSE response evidence is not bound to a durable issuer identity
- The BSE result payload carries a scrip code and a human-readable filing reference, but the persisted symbol map itself has no issuer/ISIN identity fields.
- `hasFilingEvidence` is set when EPS or a period label exists. This is not a check that the BSE result belongs to the intended issuer, nor does it establish full quarterly P&L coverage.
- A valid response from the wrong scrip code could therefore look like a successful filing lookup for the requested symbol.

**Disposition: BLOCKER** for using BSE data as verified fundamentals until the issuer identity is confirmed independently.

## Required remediation contract (not implemented)
1. Resolve symbol → NSE security-master identity first, including ISIN and exchange series where available.
2. Resolve BSE scrip code through an official BSE security-master/listing source and require exact ISIN match before caching.
3. Store mapping records with symbol, ISIN, BSE scrip code, legal issuer name, series/security type, source URL/reference, fetched/validated timestamp, and mapping status.
4. Reject or quarantine duplicate BSE scrip codes across different ISINs. Permit aliases only when they explicitly share the same issuer/ISIN and are documented.
5. Remove the “first six-digit result” fallback. Ambiguous or non-exact matches must return unresolved and must not be persisted.
6. Treat six-digit hint codes as candidates only; validate against ISIN before use.
7. Add deterministic tests for duplicate codes, stale mappings, aliases, wrong issuer search results, no exact match, changed ISIN, and missing security-master evidence.
8. Before any bulk BSE fundamentals run, audit the existing 551 mappings and quarantine unresolved or conflicting entries. Do not silently overwrite good mappings or infer identity from company-name similarity alone.

## Final disposition
- BSE map snapshot: 551 symbols, 549 unique codes, 2 duplicate-code groups.
- Resolver first-result fallback: unsafe for authoritative mapping.
- Hint-code validation: shape-only, not issuer identity.
- Official BSE quarterly P&L coverage: still not established by this module.
- No application code or mapping data changed.
- Scanner selection rules remain unchanged.
