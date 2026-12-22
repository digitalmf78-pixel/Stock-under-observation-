import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createExpressApp } from '../server.ts';
import { adminAuth } from './adminAuth.ts';
import {
  analyzeBrokerReportText,
  BrokerReportValidationError,
  MAX_BROKER_REPORT_CHARS,
} from './brokerReportAnalyzer.ts';

async function withServer(
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = await createExpressApp({
    skipPipelineWarmup: true,
    serveFrontend: false,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('Read-Only Broker Report Analyzer & /api/brain/analyze-broker-report', () => {
  it('enforces 12M vs T+21 horizon separation, red-flag extraction, F&O expiry guard, and SHADOW_UNVERIFIED <= 50% lock', () => {
    const res = analyzeBrokerReportText({
      symbol: 'MARICO',
      asOfDate: '2026-12-21',
      reportDate: '2026-12-20',
      reportText:
        'Motilal Oswal reiterates BUY on MARICO with 12M target price at Rs 850 led by margin expansion and volume growth in value-added hair oils. Watch for raw material inflation and margin compression risk in Q4.',
      swingTradePlan: {
        entryLow: 640,
        entryHigh: 655,
        stopLoss: 618,
        target1: 695,
        target2: 730,
        avwapState: 'ABOVE',
        closePrice: 650,
      },
      dryRun: true,
    });

    assert.equal(res.ok, true);
    assert.equal(res.readOnly, true);
    assert.equal(res.symbol, 'MARICO');
    assert.equal(res.symbolBadge, '[F&O]');
    assert.equal(res.isFno, true);
    assert.equal(res.pitStatus, 'PIT_VALID');
    assert.equal(res.horizon, '12M_BROKER_SHADOW');
    assert.equal(res.verified, false);
    assert.equal(res.overwroteSwingLevels, false);
    assert.equal(res.brokerMeta.broker, 'Motilal Oswal');
    assert.equal(res.brokerMeta.rating, 'BUY');
    assert.equal(res.brokerMeta.targetPrice12m, 850);

    // Must never overwrite swing levels
    assert.equal(res.swingHorizon.overwroteSwingLevels, false);
    assert.equal(res.swingHorizon.referencePlan.entryLow, 640);
    assert.equal(res.swingHorizon.referencePlan.stopLoss, 618);
    assert.equal(res.swingHorizon.referencePlan.target1, 695);
    assert.equal(res.swingHorizon.referencePlan.target2, 730);

    // Shadow guard lock
    assert.equal(res.shadowGuard.observationStatus, 'SHADOW_UNVERIFIED');
    assert.equal(res.shadowGuard.capPct, 50);
    assert.equal(res.shadowGuard.autoBoostBlocked, true);
    assert.equal(res.shadowGuard.horizonMismatch, true);

    assert.ok(Array.isArray(res.hinglishSummary.redFlags));
    assert.ok(res.hinglishSummary.redFlags.some((f) => /margin compression/i.test(f)));
    assert.ok(res.hinglishSummary.redFlags.some((f) => f.includes('16.57%')));
    assert.ok(res.hinglishSummary.valuationAndHorizonNote.includes('₹850'));
    assert.ok(res.hinglishSummary.swingFit.includes('Max 50% cap'));
    assert.ok(res.telegramPreviewText && res.telegramPreviewText.length <= 4000);
    assert.ok(res.telegramPreviewText?.includes('MARICO [F&O]'));
  });

  it('flags future reportDate (> asOfDate) as PIT_FUTURE_OR_UNVERIFIED and missing date as DATE_UNAVAILABLE', () => {
    const futureRes = analyzeBrokerReportText({
      symbol: 'PRIVISCL',
      asOfDate: '2026-12-21',
      reportDate: '2026-12-22',
      reportText:
        'Jefferies initiates BUY on PRIVISCL with target price Rs 4,900 driven by specialty chemical capex.',
    });
    assert.equal(futureRes.symbolBadge, '[N500-CASH]');
    assert.equal(futureRes.pitStatus, 'PIT_FUTURE_OR_UNVERIFIED');
    assert.equal(futureRes.brokerMeta.reportDate, '2026-12-22');
    assert.ok(futureRes.hinglishSummary.redFlags.some((f) => f.includes('2026-12-22')));

    const missingDateRes = analyzeBrokerReportText({
      symbol: 'UNKNOWNSYM99',
      asOfDate: '2026-12-21',
      reportText:
        'ICICI Securities highlights high debt and earnings lag alongside expensive valuation with SELL rating.',
    });
    assert.equal(missingDateRes.symbolBadge, '[PIT_UNVERIFIED]');
    assert.equal(missingDateRes.pitStatus, 'DATE_UNAVAILABLE');
    assert.equal(missingDateRes.brokerMeta.reportDate, null);
    assert.equal(missingDateRes.brokerMeta.targetPrice12m, null);
    assert.ok(missingDateRes.hinglishSummary.redFlags.some((f) => f.includes('DATE_UNAVAILABLE')));
    assert.ok(missingDateRes.hinglishSummary.redFlags.some((f) => /high debt/i.test(f)));
    assert.ok(missingDateRes.hinglishSummary.redFlags.some((f) => /earnings lag/i.test(f)));
    assert.ok(missingDateRes.hinglishSummary.redFlags.some((f) => /valuation mehenga/i.test(f)));
  });

  it('rejects empty reportText or oversized text (> 25,000 chars) with 400 validation error', () => {
    assert.throws(
      () => analyzeBrokerReportText({ reportText: '   ' }),
      (err: unknown) => err instanceof BrokerReportValidationError && err.statusCode === 400
    );
    assert.throws(
      () => analyzeBrokerReportText({ reportText: 'A'.repeat(MAX_BROKER_REPORT_CHARS + 1) }),
      (err: unknown) => err instanceof BrokerReportValidationError && err.statusCode === 400
    );
  });

  it('protects POST /api/brain/analyze-broker-report with 401 admin auth, returns 400 on empty text, and 200 on valid report', async () => {
    const serverSrc = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf8');
    assert.ok(
      serverSrc.includes("'/api/brain/analyze-broker-report'") &&
        serverSrc.includes('adminAuth.requireAdminAuth')
    );

    const origPass = process.env.ADMIN_PASSCODE;
    process.env.ADMIN_PASSCODE = 'test-passcode-analyzer-88';
    try {
      await withServer(async (baseUrl) => {
        // 1. Unauthenticated -> 401
        const unauthRes = await fetch(`${baseUrl}/api/brain/analyze-broker-report`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbol: 'PRIVISCL',
            reportText: 'Motilal Oswal Buy Rs 4800 target on export traction.',
          }),
        });
        assert.equal(unauthRes.status, 401);

        // Login with test passcode (in memory only)
        const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passcode: 'test-passcode-analyzer-88' }),
        });
        assert.equal(loginRes.status, 200);
        const { token } = (await loginRes.json()) as { token: string };

        // 2. Authenticated empty reportText -> 400
        const emptyRes = await fetch(`${baseUrl}/api/brain/analyze-broker-report`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ symbol: 'PRIVISCL', reportText: '' }),
        });
        assert.equal(emptyRes.status, 400);

        // 3. Authenticated valid report -> 200 matching target schema & SHADOW_UNVERIFIED lock
        const okRes = await fetch(`${baseUrl}/api/brain/analyze-broker-report`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            symbol: 'PRIVISCL',
            broker: 'Motilal Oswal',
            rating: 'BUY',
            targetPrice12m: 4850,
            reportDate: '2026-12-18',
            asOfDate: '2026-12-21',
            includeTelegramPreview: true,
            reportText:
              'Specialty chemicals demand stabilizing with strong exports. Margin expansion expected on backward integration, though working capital cycle and global FX volatility remain monitorables.',
          }),
        });
        assert.equal(okRes.status, 200);
        const json = (await okRes.json()) as ReturnType<typeof analyzeBrokerReportText>;
        assert.equal(json.ok, true);
        assert.equal(json.readOnly, true);
        assert.equal(json.symbolBadge, '[N500-CASH]');
        assert.equal(json.pitStatus, 'PIT_VALID');
        assert.equal(json.horizon, '12M_BROKER_SHADOW');
        assert.equal(json.verified, false);
        assert.equal(json.overwroteSwingLevels, false);
        assert.equal(json.brokerMeta.broker, 'Motilal Oswal');
        assert.equal(json.brokerMeta.targetPrice12m, 4850);
        assert.equal(json.shadowGuard.capPct, 50);
        assert.equal(json.shadowGuard.autoBoostBlocked, true);
        assert.ok(json.hinglishSummary.redFlags.some((f) => /working capital cycle/i.test(f)));
        assert.ok(json.hinglishSummary.redFlags.some((f) => /FX volatility/i.test(f)));
        assert.ok(json.telegramPreviewText && json.telegramPreviewText.length <= 4000);
        assert.ok(json.telegramPreviewText?.includes('Broker Report Note (12M Shadow) | PRIVISCL [N500-CASH]'));

        await adminAuth.revokeToken(token);
      });
    } finally {
      if (origPass === undefined) {
        delete process.env.ADMIN_PASSCODE;
      } else {
        process.env.ADMIN_PASSCODE = origPass;
      }
    }
  });
});
