# Module 21 — NSE XBRL Context, Entity and Unit Integrity Audit

**Date:** 2026-12-15  
**Base:** `a8d8859cc0e5bd27a16a6919e14aef2827fadaf1`  
**Scope:** Audit the NSE XBRL parser's selection of reporting contexts and numeric facts in `server/indianFundamentals.ts`. This is distinct from Module 18's ingestion coverage and Module 20's official-host / filing-reference trust boundary.  
**Disposition:** Audit only. No application code, data, scanner rules, scores, thresholds, liquidity/delivery criteria, tiers, or trade rules changed. No live exchange requests were made.

## Executive finding

The parser extracts context IDs and start/end/instant dates, then associates financial facts to contexts using `contextRef`. The inspected implementation does not validate the context's reporting entity identifier or dimensional segment/scenario, and its numeric fact extraction does not capture or validate `unitRef`. As a result, a fact can be selected based on date/context ID and tag name without proving that it belongs to the intended issuer, reporting dimension, or expected unit.

## Verified implementation findings

1. `fetchAndParseNseXbrl()` extracts contexts with a regular expression and retains context ID, dates and calculated duration. It does not extract the `xbrli:entity/xbrli:identifier` value or inspect `segment` / `scenario` dimensions.
2. `readTagByCtx()` reads numeric text and maps the first value found for each `contextRef`. It does not capture `unitRef`, validate the referenced unit definition, or check whether the unit is INR, INR/share, shares, pure, or another expected measure.
3. The metric tag readers (EPS, revenue, PAT, PBT, finance costs, debt/equity and interest coverage) share this context-only extraction path. The parser therefore has no per-tag unit contract at the point facts are accepted.
4. Quarterly contexts are selected using date duration (75–105 days) and the presence of revenue, PAT or EPS facts. The context selection does not additionally prove issuer identity or that the context is the intended consolidated/standalone dimensional member.
5. Existing parser tests exercise date contexts and selected metric tags, including PAT-only cases, but the inspected fixtures do not establish entity-identifier, dimensional-member or unitRef rejection behaviour.

## Data-integrity risk

A filing document can contain multiple entity/dimensional contexts and facts with different units. Selecting values without validating the context entity, dimensions and unit can associate an otherwise numeric fact with the wrong issuer/reporting slice or interpret a value under an incompatible measurement. This is a parser-integrity risk; it is not proof that current stored production values are wrong.

## Required remediation contract (not implemented)

1. Parse XBRL contexts structurally and retain entity identifier, period, and explicit dimensional members from segment/scenario.
2. Bind the filing to the expected issuer identity (ISIN / validated exchange security mapping) before accepting facts.
3. Define expected unit measures per metric; resolve each fact's `unitRef` against the document's unit declarations and block missing, unknown, or incompatible units.
4. Reject ambiguous duplicate facts rather than silently taking the first value; document deterministic precedence only where the filing taxonomy explicitly supports it.
5. Add offline fixtures covering wrong entity, multiple dimensional members, INR vs INR/share vs pure, missing/unknown unit references, duplicate facts, and valid official filing contexts.
6. Preserve unsupported values as missing/BLOCKED; do not introduce inferred or fabricated values.

## Acceptance criteria

- Every accepted fact is traceable to the expected issuer, period, reporting basis/dimension, metric concept and compatible unit.
- Facts from another entity or an unintended dimensional member cannot enter the selected quarterly profile.
- A numeric fact with a missing or incompatible unit cannot be promoted as a verified metric.
- Duplicate/ambiguous facts are surfaced as blocked or explicitly resolved under a documented taxonomy rule.
- Offline tests prove both valid parsing and rejection of mismatched contexts/units.

## Audit result

**PARTIAL PASS — date/context and numeric-tag extraction exist, but issuer identity, dimensional context and unitRef are not validated in the inspected parser path.** Treat raw XBRL numeric facts as incompletely constrained until those checks are enforced. This audit makes no code changes.
