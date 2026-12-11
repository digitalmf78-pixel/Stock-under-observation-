import { nsePipeline } from '../server/nsePipeline.ts';
import { calculateEmaSeries } from '../server/technicalIndicators.ts';

async function main() {
  console.log('Ensuring nsePipeline loaded...');
  await nsePipeline.ensureLoadedAsync();
  
  const overview = nsePipeline.getOverview();
  console.log('Overview latest session:', overview?.latestSessionDate);
  console.log('Market sentiment:', overview?.marketSentiment);

  const allRows = nsePipeline.getAllScreenerRows();
  console.log('Total screener rows:', allRows.length);

  // Filter liquid Mainboard stocks (turnover >= 1.5 Cr, liquidityPass === true)
  const liquidStocks = allRows.filter(r => r.liquidityPass === true && r.series === 'EQ');
  console.log('Total Liquid EQ stocks (Avg Turnover >= 1.5 Cr):', liquidStocks.length);

  // Check EMA 21 and EMA 44 state
  // Let's examine:
  // 1. Price crossing EMA 21 yesterday (bullish crossover vs bearish breakdown)
  // 2. Price crossing EMA 44 yesterday (bullish crossover vs bearish breakdown)
  // 3. EMA 21 crossing EMA 44 yesterday (EMA 21 > EMA 44 crossover)

  const priceCrossedAboveEma21: Array<any> = [];
  const priceCrossedBelowEma21: Array<any> = [];
  const priceCrossedAboveEma44: Array<any> = [];
  const priceCrossedBelowEma44: Array<any> = [];
  const ema21CrossAbove44: Array<any> = [];
  const ema21CrossBelow44: Array<any> = [];

  for (const stock of liquidStocks) {
    const history = nsePipeline.getHistoryForSymbol(stock.symbol);
    if (!history || history.length < 50) continue;

    // Filter to continuous EQ series
    const eqBars = history.filter(h => h.series === 'EQ' && h.close != null && h.close > 0 && h.volume != null && h.volume > 0);
    if (eqBars.length < 45) continue;

    const closes = eqBars.map(b => b.close as number);
    const ema21Series = calculateEmaSeries(closes, 21);
    const ema44Series = calculateEmaSeries(closes, 44);

    const n = closes.length;
    const currClose = closes[n - 1];
    const prevClose = closes[n - 2];
    const currDate = eqBars[n - 1].date;
    const prevDate = eqBars[n - 2].date;

    const currEma21 = ema21Series[n - 1];
    const prevEma21 = ema21Series[n - 2];

    const currEma44 = ema44Series[n - 1];
    const prevEma44 = ema44Series[n - 2];

    if (currEma21 !== null && prevEma21 !== null) {
      // Bullish price cross EMA 21: prevClose <= prevEma21 && currClose > currEma21
      if (prevClose <= prevEma21 && currClose > currEma21) {
        priceCrossedAboveEma21.push({
          symbol: stock.symbol,
          currClose,
          prevClose,
          currEma21: Number(currEma21.toFixed(2)),
          prevEma21: Number(prevEma21.toFixed(2)),
          changePct: stock.changePct,
          turnoverCr: stock.turnoverCr,
          avgTurnover20DCr: stock.avgTurnover20DCr,
          currDate
        });
      }
      // Bearish price cross below EMA 21: prevClose >= prevEma21 && currClose < currEma21
      if (prevClose >= prevEma21 && currClose < currEma21) {
        priceCrossedBelowEma21.push({
          symbol: stock.symbol,
          currClose,
          prevClose,
          currEma21: Number(currEma21.toFixed(2)),
          prevEma21: Number(prevEma21.toFixed(2)),
          changePct: stock.changePct,
          turnoverCr: stock.turnoverCr,
          currDate
        });
      }
    }

    if (currEma44 !== null && prevEma44 !== null) {
      // Bullish price cross EMA 44: prevClose <= prevEma44 && currClose > currEma44
      if (prevClose <= prevEma44 && currClose > currEma44) {
        priceCrossedAboveEma44.push({
          symbol: stock.symbol,
          currClose,
          prevClose,
          currEma44: Number(currEma44.toFixed(2)),
          prevEma44: Number(prevEma44.toFixed(2)),
          changePct: stock.changePct,
          turnoverCr: stock.turnoverCr,
          avgTurnover20DCr: stock.avgTurnover20DCr,
          currDate
        });
      }
      // Bearish price cross below EMA 44: prevClose >= prevEma44 && currClose < currEma44
      if (prevClose >= prevEma44 && currClose < currEma44) {
        priceCrossedBelowEma44.push({
          symbol: stock.symbol,
          currClose,
          prevClose,
          currEma44: Number(currEma44.toFixed(2)),
          prevEma44: Number(prevEma44.toFixed(2)),
          changePct: stock.changePct,
          turnoverCr: stock.turnoverCr,
          currDate
        });
      }
    }

    // EMA 21 cross EMA 44 (indicator line cross)
    if (currEma21 !== null && prevEma21 !== null && currEma44 !== null && prevEma44 !== null) {
      if (prevEma21 <= prevEma44 && currEma21 > currEma44) {
        ema21CrossAbove44.push({
          symbol: stock.symbol,
          currEma21: Number(currEma21.toFixed(2)),
          currEma44: Number(currEma44.toFixed(2)),
          changePct: stock.changePct,
          turnoverCr: stock.turnoverCr,
          currDate
        });
      }
      if (prevEma21 >= prevEma44 && currEma21 < currEma44) {
        ema21CrossBelow44.push({
          symbol: stock.symbol,
          currEma21: Number(currEma21.toFixed(2)),
          currEma44: Number(currEma44.toFixed(2)),
          changePct: stock.changePct,
          turnoverCr: stock.turnoverCr,
          currDate
        });
      }
    }
  }

  console.log('\n=== RESULTS FOR LATEST SESSION ===');
  console.log('1. Price Crossed Above EMA 21 Count:', priceCrossedAboveEma21.length);
  console.log('Sample Crossed Above EMA 21:', priceCrossedAboveEma21.slice(0, 10));

  console.log('\n2. Price Crossed Above EMA 44 Count:', priceCrossedAboveEma44.length);
  console.log('Sample Crossed Above EMA 44:', priceCrossedAboveEma44.slice(0, 10));

  console.log('\n3. Price Crossed Below EMA 21 Count:', priceCrossedBelowEma21.length);
  console.log('Sample Crossed Below EMA 21:', priceCrossedBelowEma21.slice(0, 5));

  console.log('\n4. Price Crossed Below EMA 44 Count:', priceCrossedBelowEma44.length);
  console.log('Sample Crossed Below EMA 44:', priceCrossedBelowEma44.slice(0, 5));

  console.log('\n5. EMA 21 Crossed Above EMA 44 (Golden Cross) Count:', ema21CrossAbove44.length);
  console.log('Symbols:', ema21CrossAbove44);

  console.log('\n6. EMA 21 Crossed Below EMA 44 Count:', ema21CrossBelow44.length);
  console.log('Symbols:', ema21CrossBelow44);

  // Also check Swing Radar setups for yesterday
  const swingRadarSummary = await nsePipeline.getSwingRadarSummary({
    capFilter: 'ALL',
    setupFilter: 'ALL',
    stanceFilter: 'ALL',
    maxItems: 30
  });
  console.log('\n=== SWING RADAR SUMMARY ===');
  console.log('Market Regime Snapshot:', swingRadarSummary.marketRegime);
  console.log('Active Actionable Setups:', swingRadarSummary.counts.activeActionableSetups);
  console.log('Candidates list:', swingRadarSummary.items.map((c: any) => ({
    symbol: c.symbol,
    setupType: c.setupType,
    stance: c.actionStance,
    aboveEma21: c.ema21 !== null && c.closePrice > c.ema21,
    aboveEma44: c.ema44 !== null && c.closePrice > c.ema44,
    distFromEma21Pct: c.distFromEma21Pct
  })));
}

main().catch(err => {
  console.error('Error in script:', err);
  process.exit(1);
});
