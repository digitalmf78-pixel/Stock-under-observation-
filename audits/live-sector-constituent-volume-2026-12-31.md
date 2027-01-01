# Live Sector Rotation constituent quotes and volume · 31 December 2026

The live sector dashboard estimated average traded shares by dividing 20-day average rupee turnover by the latest close. A stale constituent price could count toward breadth. A partial-session volume could be treated as the day's total after close.

The dashboard, advisor and coordinator now use Bhavcopy volume for the same series over the 20 completed sessions before the quote. During trading the projection uses the exchange observation time. After close it requires a closing observation for the latest completed session. A BSE quote cannot supply volume for an NSE baseline. Missing volume or incomplete history yields unavailable RVOL. A reported zero with complete history yields zero. Only eligible observations contribute to movers and breadth. The sector cache also expires at session transitions.

Local regression evidence covers a 10:15 IST observation of 240 shares against 1,000 average shares, read at 10:20 IST. Expected projected RVOL is 1.00. A 15:29 observation is ineligible after close, while a 15:30 observation with the same volume returns 0.24. Additional cases cover missing observations, zero, mixed series, a weekend reference, the pre-open session and mismatched symbols. The sector and shared pace tests passed (10/10).

Live Google AI Studio verification remains pending owner sync. This check covers sampled stocks. Index-provider timestamps require separate verification.

## Nifty and sector index session alignment · 31 December

An isolated dashboard test reproduced a spurious +2 percentage point relative return with a 30 December sector quote (+3%) and a 31 December benchmark (+1%). The NSE response time had been discarded, Yahoo timestamps were used only for the display date, and unavailable feeds could still display the request date.

The service checks the observation time on both feeds before selecting an index or calculating relative strength. An explicit row timestamp takes precedence over the batch timestamp. An eligible Yahoo snapshot can replace a missing, stale or incomplete NSE snapshot as a unit. A missing benchmark change leaves relative strength unavailable. The reference date comes from an accepted observation. The test also exercises delayed intraday data, incomplete closes and the 24 December close over the Christmas weekend. These checks use fixture feeds. Live Google AI Studio verification remains pending sync.

## Overview and AI Advisor display of partial sector data

The Overview previously mixed absolute sector returns and spreads against Nifty in the same ranking. Taking the first and last three rows also put positive returns among falling sectors when all returns were positive. The sector panel called partial intraday coverage an EOD fallback. The advisor accepted populated placeholder rows as a live result and used the HTTP fetch time as the reference date, including on weekends.

The Overview now ranks by measured Nifty spreads when available or by sector returns when the benchmark is unavailable. Zero belongs to neither directional list. Rotation-score fallback has its own EOD labels. The sector panel identifies partial and closing snapshots. The advisor uses a dated sector observation, including a measured constituent change when the index is unavailable. With no usable sector observation it uses dated EOD evidence or reports unavailable.

Regression fixtures cover positive-only returns, zero, mixed benchmark coverage, an empty sector feed and a 24 December close fetched on 27 December. Verification of the deployed Google AI Studio screens remains pending owner sync.

## Integration check · 1 January 2027

The updated main branch included SQL operation retries but had lost the event-store cooldown. The existing socket-outage test observed two SQL writes where one was expected. The store now retains local events, suppresses repeated SQL access for 60 seconds after a failure and reconciles pending events on the next operation after cooldown. A regression assertion verifies both locally retained events and the first new event reach the recovered SQL port.

## Sector Watch Desk · 1 January 2027

The archived 31 December desk snapshot on main at bcc6ea5 listed Other Electrical Equipment, Services, Holding Company and Textiles as its four laggards. All four primary returns were null. Reversing a null-last sort had put missing observations first in the bottom list.

Both top and bottom lists now require a measured change. A measured zero remains eligible. The same sector-return calculation used by the Advisor accepts a constituent average when index change is unavailable. The desk labels the last close and stores the exchange observation date. If a live snapshot has no usable observations for the requested session, the desk uses measured EOD returns for the scanner session, or reports unavailable.

A normal sync rebuilds legacy rankings once, preserving session counts. An explicit risk-watch refresh can use a newer observation through its requested date and records the market date in history. Regression cases cover migration, same-session duplicates, closing snapshots fetched on a weekend, explicit refresh, missing data and future observations. The previously archived snapshot remains evidence of the original issue.
