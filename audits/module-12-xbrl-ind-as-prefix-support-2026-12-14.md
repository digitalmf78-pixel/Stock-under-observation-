# Module 12 audit — NSE XBRL `in-ind-as` metric prefix support

Date: 2026-12-14

## Finding

The NSE XBRL parser in `server/indianFundamentals.ts` matched metric tags only when prefixed by `in-capmkt` or `in-bse-fin`. A public, independent parser for NSE Integrated Filing documents reports that filers use `in-bse-fin`, `in-capmkt`, and `in-ind-as` interchangeably for the same tags. NSE's official XBRL information page separately lists multiple Integrated Filing Financial taxonomy families.

This is third-party observed-format evidence, not a direct inspection of an NSE XML instance in this audit. The official NSE archive XML/taxonomy downloads could not be fetched by the available retrieval path. Therefore this change addresses the narrowly evidenced prefix omission; it does not certify all NSE taxonomy families or all metric mappings.

## Change

- Added `in-ind-as` as an accepted metric namespace prefix in the existing NSE XBRL metric and reporting-basis tag expressions.
- Added a deterministic PAT-only parser regression fixture using the `in-ind-as` prefix.
- Did not change financial calculations, source selection, filing ordering, scanner rules, scores, thresholds, tiers, delivery/liquidity gates, or trading behavior.

## Evidence and limitations

- NSE official XBRL Filing Information lists separate Integrated Filing Financial formats/taxonomies including Ind AS, Other than Banks, Banking, NBFC, General Insurance, and Life Insurance.
- Independent `nse-xbrl` project documents observed interchangeability of `in-bse-fin`, `in-capmkt`, and `in-ind-as` prefixes for the same tags; its fetch mechanism is explicitly unofficial/cookie-based.
- Direct sample NSE XML and taxonomy ZIP were not available through the current retrieval path. The regression fixture is synthetic and validates prefix matching only.
- Live NSE XBRL/BSE validation and Google AI Studio runtime validation remain outstanding.

## Validation

Pending PR-head CI, focused parser tests, and Module 12 frozen replay. Do not merge unless exact PR-head Full CI and focused audit pass.
