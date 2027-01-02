# Stock Detail breakout backtest report

On 2 January 2027 the archived regression fixture with one verified winning trade and no losses returned a profit factor of 9.99. The average realized reward/risk field also substituted the winning trade's R when no losing trade existed to supply the denominator.

The simulation now returns null for each undefined ratio. Both the combined and per-basis reports show “No gross loss” when profitable trades exist without gross losses. A loss-only sample still yields a measured profit factor of zero. The mixed win/loss fixture checks the numerical factor against the realized R of its two trades.

The card previously retained coverage from the preceding run during loading and accepted a response without checking its symbol or settings. The report, including its coverage, trades and win rate, now belongs to the current request. Incoming data must match the symbol, holding period, target R, stop mode and signal scope.

Eight targeted tests passed across the simulator and report client. These include a mismatched response for each control, symbol validation and a symbol containing an ampersand. Google AI Studio verification is pending sync.
