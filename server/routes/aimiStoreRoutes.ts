import { Router, type NextFunction } from 'express';
import { requireAuth, type AuthRequest } from '../../src/middleware/auth.ts';
import { adminAuth } from '../adminAuth.ts';
import { createPool } from '../../src/db/index.ts';
import { isIsoCalendarDate, parseLimit, parseOptionalBoolean, parseOptionalFiniteNumber, parseOptionalPercentage, parseOptionalIsoDate, parseOptionalIsoUtcTimestamp, parseOptionalRecord, parseOptionalBoundedString, parseRequiredBoundedString, parseOptionalEnum } from './aimiStoreValidation.ts';
import { createFixedWindowRateLimiter } from './aimiStoreRateLimit.ts';
import {
  appendAimiEvent,
  getOrCreateUser,
  listAimiEvents,
  listCasebookEntries,
  listForecastLedgerEntries,
  listWorkerCheckpoints,
  recordForecastEntry,
  upsertCasebookEntry,
  upsertWorkerCheckpoint,
} from '../../src/db/aimiStore.ts';

export interface AimiStoreRouterDependencies {
  requireAuth: typeof requireAuth;
  requireAdminAuth: typeof adminAuth.requireAdminAuth;
  createPool: typeof createPool;
  appendAimiEvent: typeof appendAimiEvent;
  getOrCreateUser: typeof getOrCreateUser;
  listAimiEvents: typeof listAimiEvents;
  listCasebookEntries: typeof listCasebookEntries;
  listForecastLedgerEntries: typeof listForecastLedgerEntries;
  listWorkerCheckpoints: typeof listWorkerCheckpoints;
  recordForecastEntry: typeof recordForecastEntry;
  upsertCasebookEntry: typeof upsertCasebookEntry;
  upsertWorkerCheckpoint: typeof upsertWorkerCheckpoint;
}

const defaultDependencies: AimiStoreRouterDependencies = {
  requireAuth,
  requireAdminAuth: adminAuth.requireAdminAuth,
  createPool,
  appendAimiEvent,
  getOrCreateUser,
  listAimiEvents,
  listCasebookEntries,
  listForecastLedgerEntries,
  listWorkerCheckpoints,
  recordForecastEntry,
  upsertCasebookEntry,
  upsertWorkerCheckpoint,
};

export function createAimiStoreRouter(
  overrides: Partial<AimiStoreRouterDependencies> = {},
) {
  const dependencies = { ...defaultDependencies, ...overrides };
  const aimiStoreRouter = Router();

const allowAimiWrite = createFixedWindowRateLimiter({ maxRequests: 30, windowMs: 60_000 });

function aimiWriteRateLimit(req: AuthRequest, res: import('express').Response, next: NextFunction): void {
  const identity = req.user?.uid || req.ip || 'unknown';
  const decision = allowAimiWrite(identity);
  if (!decision.allowed) {
    res.set('Retry-After', String(decision.retryAfterSeconds));
    res.status(429).json({ error: 'AIMI write rate limit exceeded. Retry later.' });
    return;
  }
  next();
}

const isIsoDate = isIsoCalendarDate;

function parseQuerySymbol(value: unknown) {
  return parseOptionalBoundedString(value, 32, { uppercase: true });
}

function invalidQueryDate(value: unknown): boolean {
  return value !== undefined && (typeof value !== 'string' || !isIsoDate(value));
}

function recordOrEmpty(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

aimiStoreRouter.use(dependencies.requireAuth);

/** Read-only PostgreSQL readiness probe; never exposes connection details. */
aimiStoreRouter.get('/health', dependencies.requireAdminAuth, async (_req, res) => {
  const startedAt = Date.now();
  try {
    await dependencies.createPool().query('SELECT 1');
    res.json({ status: 'READY', database: 'reachable', latencyMs: Date.now() - startedAt });
  } catch {
    res.status(503).json({
      status: 'UNAVAILABLE',
      database: 'unreachable',
      latencyMs: Date.now() - startedAt,
    });
  }
});

aimiStoreRouter.get('/events', async (req: AuthRequest, res) => {
  try {
    const parsedSymbol = parseQuerySymbol(req.query.symbol);
    if (!parsedSymbol.valid) {
      res.status(400).json({ error: 'symbol must be a single non-empty string of at most 32 characters.' });
      return;
    }
    const symbol = parsedSymbol.value;
    if (invalidQueryDate(req.query.asOfDate)) {
      res.status(400).json({ error: 'asOfDate must be a valid YYYY-MM-DD date.' });
      return;
    }
    const limit = parseLimit(req.query.limit, 200);
    if (limit === null) {
      res.status(400).json({ error: 'limit must be an integer between 1 and 200.' });
      return;
    }
    const asOfDate = typeof req.query.asOfDate === 'string' ? req.query.asOfDate : undefined;
    const rows = await dependencies.listAimiEvents({ symbol, asOfDate, limit });
    res.json({ events: rows });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to load AIMI events';
    res.status(500).json({ error: message });
  }
});

aimiStoreRouter.post('/events', dependencies.requireAdminAuth, aimiWriteRateLimit, async (req: AuthRequest, res) => {
  try {
    const body = recordOrEmpty(req.body);
    const eventKey = parseRequiredBoundedString(body.eventKey, 256);
    const eventType = parseRequiredBoundedString(body.eventType, 64);
    const source = parseRequiredBoundedString(body.source, 128);
    if (!eventKey.valid || !eventType.valid || !source.valid || !isIsoDate(body.asOfDate)) {
      res.status(400).json({ error: 'eventKey (max 256 chars), eventType (max 64 chars), source (max 128 chars), and YYYY-MM-DD asOfDate are required.' });
      return;
    }

    const payload = parseOptionalRecord(body.payloadJson);
    const severity = body.severity === undefined
      ? { valid: true as const, value: 'INFO' }
      : parseOptionalBoundedString(body.severity, 32, { uppercase: true });
    const symbol = body.symbol === undefined || body.symbol === null
      ? { valid: true as const, value: null }
      : parseOptionalBoundedString(body.symbol, 32, { uppercase: true });
    if (!payload.valid || !severity.valid || !symbol.valid) {
      res.status(400).json({ error: 'payloadJson must be a JSON object; severity must be a non-empty string of at most 32 characters; symbol must be a non-empty string of at most 32 characters when supplied.' });
      return;
    }
    const user = await dependencies.getOrCreateUser(req.user!.uid, req.user!.email ?? '');
    const inserted = await dependencies.appendAimiEvent({
      eventKey: eventKey.value,
      eventType: eventType.value,
      symbol: symbol.value ?? null,
      asOfDate: body.asOfDate,
      source: source.value,
      severity: severity.value!,
      payloadJson: payload.value,
      createdByUserId: user.id,
    });
    res.status(inserted ? 201 : 200).json({ created: Boolean(inserted), event: inserted });
  } catch (error) {
    if (error instanceof Error && error.message === 'AIMI_EVENT_KEY_CONFLICT') {
      res.status(409).json({ error: 'Event key already exists with different content.' });
      return;
    }
    const message = error instanceof Error ? error.message : 'Failed to append AIMI event';
    res.status(500).json({ error: message });
  }
});

aimiStoreRouter.get('/casebook', async (req: AuthRequest, res) => {
  try {
    const parsedSymbol = parseQuerySymbol(req.query.symbol);
    if (!parsedSymbol.valid) {
      res.status(400).json({ error: 'symbol must be a single non-empty string of at most 32 characters.' });
      return;
    }
    const symbol = parsedSymbol.value;
    if (invalidQueryDate(req.query.cutoffDate)) {
      res.status(400).json({ error: 'cutoffDate must be a valid YYYY-MM-DD date.' });
      return;
    }
    const limit = parseLimit(req.query.limit, 400);
    if (limit === null) {
      res.status(400).json({ error: 'limit must be an integer between 1 and 400.' });
      return;
    }
    const cutoffDate = typeof req.query.cutoffDate === 'string' ? req.query.cutoffDate : undefined;
    const rows = await dependencies.listCasebookEntries({ symbol, cutoffDate, limit });
    res.json({ cases: rows });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to load casebook entries';
    res.status(500).json({ error: message });
  }
});

aimiStoreRouter.post('/casebook', dependencies.requireAdminAuth, aimiWriteRateLimit, async (req: AuthRequest, res) => {
  try {
    const body = recordOrEmpty(req.body);
    const symbol = parseRequiredBoundedString(body.symbol, 32, { uppercase: true });
    if (!symbol.valid || !isIsoDate(body.spikeDate)) {
      res.status(400).json({ error: 'symbol (max 32 chars) and YYYY-MM-DD spikeDate are required.' });
      return;
    }

    const parsePatchNumber = (value: unknown) => value === undefined
      ? { valid: true as const, value: undefined }
      : parseOptionalFiniteNumber(value);
    const rvol = parsePatchNumber(body.rvol);
    const deliveryPct = body.deliveryPct === undefined ? { valid: true as const, value: undefined } : parseOptionalPercentage(body.deliveryPct);
    const forwardOutcome5dPct = parsePatchNumber(body.forwardOutcome5dPct);
    const maxAdverseExcursionPct = parsePatchNumber(body.maxAdverseExcursionPct);
    const catalystVerified = parseOptionalBoolean(body.catalystVerified);
    const lowSample = parseOptionalBoolean(body.lowSample);
    const maturityDate = body.forwardOutcomeMaturityDate === undefined
      ? { valid: true as const, value: undefined }
      : parseOptionalIsoDate(body.forwardOutcomeMaturityDate);
    const metadata = body.metadataJson === undefined
      ? { valid: true as const, value: undefined }
      : parseOptionalRecord(body.metadataJson);
    const sampleFlag = parseOptionalEnum(body.sampleFlag, ['OK', 'LOW_SAMPLE'] as const);
    const sectorRank = parseOptionalBoundedString(body.sectorRank, 64);
    const catalystTag = parseOptionalBoundedString(body.catalystTag, 128);
    const preSpikeEmaStructure = parseOptionalBoundedString(body.preSpikeEmaStructure, 256);
    if (!rvol.valid || !deliveryPct.valid || !forwardOutcome5dPct.valid || !maxAdverseExcursionPct.valid ||
        !catalystVerified.valid || !lowSample.valid || !maturityDate.valid || !metadata.valid || !sampleFlag.valid ||
        !sectorRank.valid || !catalystTag.valid || !preSpikeEmaStructure.valid) {
      res.status(400).json({ error: 'Casebook fields must use valid JSON types, bounded strings, numbers, booleans, dates, enums, and metadata objects; deliveryPct must be 0–100.' });
      return;
    }
    const hasOutcomeValue = forwardOutcome5dPct.value !== undefined || maxAdverseExcursionPct.value !== undefined;
    const hasOutcomeBundle = forwardOutcome5dPct.value !== undefined &&
      maxAdverseExcursionPct.value !== undefined &&
      typeof maturityDate.value === 'string';
    const hasPartialOutcomeBundle = hasOutcomeValue && !hasOutcomeBundle;
    const hasMaturityWithoutOutcome = typeof maturityDate.value === 'string' && !hasOutcomeValue;
    if (hasPartialOutcomeBundle || hasMaturityWithoutOutcome) {
      res.status(400).json({ error: 'Forward outcome, maximum adverse excursion, and maturity date must be supplied together.' });
      return;
    }
    const user = await dependencies.getOrCreateUser(req.user!.uid, req.user!.email ?? '');
    const saved = await dependencies.upsertCasebookEntry({
      symbol: symbol.value,
      spikeDate: body.spikeDate,
      rvol: rvol.value,
      deliveryPct: deliveryPct.value,
      sectorRank: sectorRank.value,
      catalystTag: catalystTag.value,
      catalystVerified: catalystVerified.value,
      preSpikeEmaStructure: preSpikeEmaStructure.value,
      forwardOutcome5dPct: forwardOutcome5dPct.value,
      maxAdverseExcursionPct: maxAdverseExcursionPct.value,
      forwardOutcomeMaturityDate: maturityDate.value,
      sampleFlag: sampleFlag.value,
      lowSample: lowSample.value,
      metadataJson: metadata.value,
      createdByUserId: user.id,
    });
    res.json({ caseEntry: saved });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to save casebook entry';
    res.status(500).json({ error: message });
  }
});

aimiStoreRouter.get('/forecasts', async (req: AuthRequest, res) => {
  try {
    const parsedSymbol = parseQuerySymbol(req.query.symbol);
    if (!parsedSymbol.valid) {
      res.status(400).json({ error: 'symbol must be a single non-empty string of at most 32 characters.' });
      return;
    }
    const symbol = parsedSymbol.value;
    const statusValue = typeof req.query.status === 'string'
      ? req.query.status.trim().toUpperCase()
      : req.query.status;
    const status = parseOptionalEnum(statusValue, ['OPEN', 'EVALUATED', 'VOID'] as const);
    if (!status.valid) {
      res.status(400).json({ error: 'status must be one of OPEN, EVALUATED, or VOID.' });
      return;
    }
    const limit = parseLimit(req.query.limit, 200);
    if (limit === null) {
      res.status(400).json({ error: 'limit must be an integer between 1 and 200.' });
      return;
    }
    const rows = await dependencies.listForecastLedgerEntries({ symbol, status: status.value, limit });
    res.json({ forecasts: rows });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to load forecast ledger';
    res.status(500).json({ error: message });
  }
});

aimiStoreRouter.post('/forecasts', dependencies.requireAdminAuth, aimiWriteRateLimit, async (req: AuthRequest, res) => {
  try {
    const body = recordOrEmpty(req.body);
    const forecastKey = parseRequiredBoundedString(body.forecastKey, 256);
    const symbol = parseRequiredBoundedString(body.symbol, 32, { uppercase: true });
    const modelVersion = parseRequiredBoundedString(body.modelVersion, 64);
    const thesis = parseRequiredBoundedString(body.thesis, 2000);
    if (!forecastKey.valid || !symbol.valid || !modelVersion.valid || !thesis.valid || !isIsoDate(body.asOfDate)) {
      res.status(400).json({
        error: 'forecastKey (max 256 chars), symbol (max 32 chars), modelVersion (max 64 chars), thesis (max 2000 chars), and YYYY-MM-DD asOfDate are required.',
      });
      return;
    }

    const confidencePct = parseOptionalPercentage(body.confidencePct);
    const payload = parseOptionalRecord(body.payloadJson);
    const horizonDays = body.horizonDays === undefined ? 5 : body.horizonDays;
    if (!confidencePct.valid || !payload.valid || typeof horizonDays !== 'number' || !Number.isInteger(horizonDays) || horizonDays < 1 || horizonDays > 365) {
      res.status(400).json({ error: 'horizonDays must be an integer from 1 to 365; confidencePct must be between 0 and 100; payloadJson must be an object.' });
      return;
    }
    const user = await dependencies.getOrCreateUser(req.user!.uid, req.user!.email ?? '');
    const inserted = await dependencies.recordForecastEntry({
      forecastKey: forecastKey.value,
      symbol: symbol.value,
      asOfDate: body.asOfDate,
      horizonDays: Number(horizonDays),
      modelVersion: modelVersion.value,
      thesis: thesis.value,
      confidencePct: confidencePct.value,
      payloadJson: payload.value,
      createdByUserId: user.id,
    });
    res.status(inserted ? 201 : 200).json({ created: Boolean(inserted), forecast: inserted });
  } catch (error) {
    if (error instanceof Error && error.message === 'AIMI_FORECAST_KEY_CONFLICT') {
      res.status(409).json({ error: 'Forecast key already exists with different content.' });
      return;
    }
    const message = error instanceof Error ? error.message : 'Failed to save forecast entry';
    res.status(500).json({ error: message });
  }
});

aimiStoreRouter.get('/checkpoints', dependencies.requireAdminAuth, async (_req: AuthRequest, res) => {
  try {
    const rows = await dependencies.listWorkerCheckpoints();
    res.json({ checkpoints: rows });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to load worker checkpoints';
    res.status(500).json({ error: message });
  }
});

aimiStoreRouter.post('/checkpoints', dependencies.requireAdminAuth, aimiWriteRateLimit, async (req: AuthRequest, res) => {
  try {
    const body = recordOrEmpty(req.body);
    const workerName = parseOptionalBoundedString(body.workerName, 128);
    const lastStatus = parseOptionalBoundedString(body.lastStatus, 16, { uppercase: true });
    const lastRunId = body.lastRunId === undefined || body.lastRunId === null
      ? { valid: true as const, value: body.lastRunId as null | undefined }
      : parseOptionalBoundedString(body.lastRunId, 128);
    const lastError = body.lastError === undefined || body.lastError === null
      ? { valid: true as const, value: body.lastError as null | undefined }
      : parseOptionalBoundedString(body.lastError, 500);
    if (!workerName.valid || !workerName.value || !lastStatus.valid || !lastStatus.value ||
        !lastRunId.valid || !lastError.valid) {
      res.status(400).json({ error: 'workerName (1-128 chars), lastStatus, lastRunId (max 128 chars), and lastError (max 500 chars) must use valid values.' });
      return;
    }

    const lastSessionDate = body.lastSessionDate === undefined
      ? { valid: true as const, value: undefined }
      : parseOptionalIsoDate(body.lastSessionDate);
    const cursorJson = body.cursorJson === undefined
      ? { valid: true as const, value: undefined }
      : parseOptionalRecord(body.cursorJson);
    const lastStartedAt = body.lastStartedAt === undefined
      ? { valid: true as const, value: undefined }
      : parseOptionalIsoUtcTimestamp(body.lastStartedAt);
    const lastCompletedAt = body.lastCompletedAt === undefined
      ? { valid: true as const, value: undefined }
      : parseOptionalIsoUtcTimestamp(body.lastCompletedAt);
    if (!['IDLE', 'RUNNING', 'OK', 'FAILED'].includes(lastStatus.value) ||
        !lastSessionDate.valid || !cursorJson.valid || !lastStartedAt.valid || !lastCompletedAt.valid) {
      res.status(400).json({ error: 'Checkpoint status, session date, cursor JSON, and timestamps must be valid.' });
      return;
    }
    const saved = await dependencies.upsertWorkerCheckpoint({
      workerName: workerName.value,
      lastRunId: lastRunId.value,
      lastSessionDate: lastSessionDate.value,
      lastStatus: lastStatus.value,
      cursorJson: cursorJson.value,
      lastError: lastError.value,
      lastStartedAt: lastStartedAt.value,
      lastCompletedAt: lastCompletedAt.value,
    });
    res.json({ checkpoint: saved });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to save worker checkpoint';
    res.status(500).json({ error: message });
  }
});

  return aimiStoreRouter;
}

export const aimiStoreRouter = createAimiStoreRouter();
