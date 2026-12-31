# Live Sector Rotation constituent quotes and volume · 31 December 2026

The live sector dashboard estimated average traded shares by dividing 20-day average rupee turnover by the latest close. A stale constituent price could count toward breadth. A partial-session volume could be treated as the day's total after close.

The dashboard, advisor and coordinator now use Bhavcopy volume for the same series over the 20 completed sessions before the quote. During trading the projection uses the exchange observation time. After close it requires a closing observation for the latest completed session. A BSE quote cannot supply volume for an NSE baseline. Missing volume or incomplete history yields unavailable RVOL. A reported zero with complete history yields zero. Only eligible observations contribute to movers and breadth. The sector cache also expires at session transitions.

Local regression evidence covers a 10:15 IST observation of 240 shares against 1,000 average shares, read at 10:20 IST. Expected projected RVOL is 1.00. A 15:29 observation is ineligible after close, while a 15:30 observation with the same volume returns 0.24. Additional cases cover missing observations, zero, mixed series, a weekend reference, the pre-open session and mismatched symbols. The sector and shared pace tests passed (10/10).

Live Google AI Studio verification remains pending owner sync. This check covers sampled stocks. Index-provider timestamps require separate verification.

## Nifty and sector index session alignment · 31 December

An isolated dashboard test reproduced a spurious +2 percentage point relative return with a 30 December sector quote (+3%) and a 31 December benchmark (+1%). The NSE response time had been discarded, Yahoo timestamps were used only for the display date, and unavailable feeds could still display the request date.

The service checks the observation time on both feeds before selecting an index or calculating relative strength. An explicit row timestamp takes precedence over the batch timestamp. An eligible Yahoo snapshot can replace a missing, stale or incomplete NSE snapshot as a unit. A missing benchmark change leaves relative strength unavailable. The reference date comes from an accepted observation. The test also exercises delayed intraday data, incomplete closes and the 24 December close over the Christmas weekend. These checks use fixture feeds. Live Google AI Studio verification remains pending sync.
