# Module 12 — NSE XBRL namespace-prefix handling

Date: 2026-12-14

## Finding
The NSE XBRL parser previously required literal `xbrli` and `in-capmkt` prefixes. XML namespace prefixes are aliases; equivalent documents can bind the official XBRL instance and NSE capital-market namespace URIs to other prefixes. Such valid filings could therefore be skipped or have their metrics missed.

## Change
- Resolve the XBRL instance prefix using the official instance namespace URI.
- Resolve NSE concept prefixes using the official NSE capital-market namespace URI.
- Use the resolved prefixes for contexts, periods, supported financial concepts, and reporting-basis extraction.
- Preserve the existing declared `in-bse-fin` fallback.
- Add an alternate-prefix PAT growth regression test.

## Scope and limitations
No scanner rules, thresholds, scoring, ranking, or stock-selection behavior changed. This is a parser compatibility fix only. The regression fixture is deterministic and does not prove that a live NSE filing has been parsed successfully. Module 12 remains incomplete pending live NSE XBRL/BSE source validation and Google AI Studio runtime validation.
