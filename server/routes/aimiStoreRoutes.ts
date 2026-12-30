import { Router, type RequestHandler } from 'express';
import { requireAdminRole, requireAuth, type AuthRequest } from '../../src/middleware/auth.ts';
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

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && ISO_DATE_RE.test(value);
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function recordOrEmpty(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseOptionalDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

export interface AimiStoreRouterDependencies {
  requireAuthMiddleware?: RequestHandler;
  requireAdminMiddleware?: RequestHandler;
  store?: {
    getOrCreateUser: typeof getOrCreateUser;
    appendAimiEvent: typeof appendAimiEvent;
    listAimiEvents: typeof listAimiEvents;
    upsertCasebookEntry: typeof upsertCasebookEntry;
    listCasebookEntries: typeof listCasebookEntries;
    recordForecastEntry: typeof recordForecastEntry;
    listForecastLedgerEntries: typeof listForecastLedgerEntries;
    upsertWorkerCheckpoint: typeof upsertWorkerCheckpoint;
    listWorkerCheckpoints: typeof listWorkerCheckpoints;
  };
}

export function createAimiStoreRouter(deps: AimiStoreRouterDependencies = {}) {
  const router = Router();
  const authMiddleware = deps.requireAuthMiddleware ?? requireAuth;
  const adminMiddleware = deps.requireAdminMiddleware ?? requireAdminRole;
  const store = deps.store ?? {
    getOrCreateUser,
    appendAimiEvent,
    listAimiEvents,
    upsertCasebookEntry,
    listCasebookEntries,
    recordForecastEntry,
    listForecastLedgerEntries,
    upsertWorkerCheckpoint,
    listWorkerCheckpoints,
  };

  router.use(authMiddleware);
  router.use(adminMiddleware);

  router.get('/events', async (req: AuthRequest, res) => {
    try {
      const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim() : undefined;
      const asOfDate =
        typeof req.query.asOfDate === 'string' && isIsoDate(req.query.asOfDate)
          ? req.query.asOfDate
          : undefined;
      const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const rows = await store.listAimiEvents({ symbol, asOfDate, limit });
      res.json({ events: rows });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load AIMI events';
      res.status(500).json({ error: message });
    }
  });

  router.post('/events', async (req: AuthRequest, res) => {
    try {
      const body = recordOrEmpty(req.body);
      const eventKey = typeof body.eventKey === 'string' ? body.eventKey.trim() : '';
      const eventType = typeof body.eventType === 'string' ? body.eventType.trim() : '';
      const source = typeof body.source === 'string' ? body.source.trim() : '';
      if (!eventKey || !eventType || !source || !isIsoDate(body.asOfDate)) {
        res.status(400).json({ error: 'eventKey, eventType, source, and YYYY-MM-DD asOfDate are required.' });
        return;
      }

      const user = await store.getOrCreateUser(req.user!.uid, req.user!.email ?? '');
      const inserted = await store.appendAimiEvent({
        eventKey,
        eventType,
        symbol: typeof body.symbol === 'string' ? body.symbol.trim() : null,
        asOfDate: body.asOfDate,
        source,
        severity: typeof body.severity === 'string' ? body.severity.trim().toUpperCase() : 'INFO',
        payloadJson: recordOrEmpty(body.payloadJson),
        createdByUserId: user.id,
      });
      res.status(inserted ? 201 : 200).json({ created: Boolean(inserted), event: inserted });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to append AIMI event';
      res.status(500).json({ error: message });
    }
  });

  router.get('/casebook', async (req: AuthRequest, res) => {
    try {
      const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim() : undefined;
      const cutoffDate =
        typeof req.query.cutoffDate === 'string' && isIsoDate(req.query.cutoffDate)
          ? req.query.cutoffDate
          : undefined;
      const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const rows = await store.listCasebookEntries({ symbol, cutoffDate, limit });
      res.json({ cases: rows });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load casebook entries';
      res.status(500).json({ error: message });
    }
  });

  router.post('/casebook', async (req: AuthRequest, res) => {
    try {
      const body = recordOrEmpty(req.body);
      const symbol = typeof body.symbol === 'string' ? body.symbol.trim() : '';
      if (!symbol || !isIsoDate(body.spikeDate)) {
        res.status(400).json({ error: 'symbol and YYYY-MM-DD spikeDate are required.' });
        return;
      }

      const user = await store.getOrCreateUser(req.user!.uid, req.user!.email ?? '');
      const saved = await store.upsertCasebookEntry({
        symbol,
        spikeDate: body.spikeDate,
        rvol: finiteOrNull(body.rvol),
        deliveryPct: finiteOrNull(body.deliveryPct),
        sectorRank: typeof body.sectorRank === 'string' ? body.sectorRank.trim() : null,
        catalystTag: typeof body.catalystTag === 'string' ? body.catalystTag.trim() : null,
        catalystVerified: Boolean(body.catalystVerified),
        preSpikeEmaStructure:
          typeof body.preSpikeEmaStructure === 'string' ? body.preSpikeEmaStructure.trim() : null,
        forwardOutcome5dPct: finiteOrNull(body.forwardOutcome5dPct),
        maxAdverseExcursionPct: finiteOrNull(body.maxAdverseExcursionPct),
        forwardOutcomeMaturityDate: isIsoDate(body.forwardOutcomeMaturityDate)
          ? body.forwardOutcomeMaturityDate
          : null,
        sampleFlag: body.sampleFlag === 'OK' ? 'OK' : 'LOW_SAMPLE',
        lowSample: body.lowSample !== undefined ? Boolean(body.lowSample) : true,
        metadataJson: recordOrEmpty(body.metadataJson),
        createdByUserId: user.id,
      });
      res.json({ caseEntry: saved });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to save casebook entry';
      res.status(500).json({ error: message });
    }
  });

  router.get('/forecasts', async (req: AuthRequest, res) => {
    try {
      const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim() : undefined;
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : undefined;
      const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const rows = await store.listForecastLedgerEntries({ symbol, status, limit });
      res.json({ forecasts: rows });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load forecast ledger';
      res.status(500).json({ error: message });
    }
  });

  router.post('/forecasts', async (req: AuthRequest, res) => {
    try {
      const body = recordOrEmpty(req.body);
      const forecastKey = typeof body.forecastKey === 'string' ? body.forecastKey.trim() : '';
      const symbol = typeof body.symbol === 'string' ? body.symbol.trim() : '';
      const modelVersion = typeof body.modelVersion === 'string' ? body.modelVersion.trim() : '';
      const thesis = typeof body.thesis === 'string' ? body.thesis.trim() : '';
      if (!forecastKey || !symbol || !modelVersion || !thesis || !isIsoDate(body.asOfDate)) {
        res.status(400).json({
          error: 'forecastKey, symbol, modelVersion, thesis, and YYYY-MM-DD asOfDate are required.',
        });
        return;
      }

      const user = await store.getOrCreateUser(req.user!.uid, req.user!.email ?? '');
      const inserted = await store.recordForecastEntry({
        forecastKey,
        symbol,
        asOfDate: body.asOfDate,
        horizonDays:
          typeof body.horizonDays === 'number' && Number.isInteger(body.horizonDays) && body.horizonDays > 0
            ? body.horizonDays
            : 5,
        modelVersion,
        thesis,
        confidencePct: finiteOrNull(body.confidencePct),
        payloadJson: recordOrEmpty(body.payloadJson),
        createdByUserId: user.id,
      });
      res.status(inserted ? 201 : 200).json({ created: Boolean(inserted), forecast: inserted });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to save forecast entry';
      res.status(500).json({ error: message });
    }
  });

  router.get('/checkpoints', async (_req: AuthRequest, res) => {
    try {
      const rows = await store.listWorkerCheckpoints();
      res.json({ checkpoints: rows });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load worker checkpoints';
      res.status(500).json({ error: message });
    }
  });

  router.post('/checkpoints', async (req: AuthRequest, res) => {
    try {
      const body = recordOrEmpty(req.body);
      const workerName = typeof body.workerName === 'string' ? body.workerName.trim() : '';
      const lastStatus = typeof body.lastStatus === 'string' ? body.lastStatus.trim().toUpperCase() : '';
      if (!workerName || !lastStatus) {
        res.status(400).json({ error: 'workerName and lastStatus are required.' });
        return;
      }

      const saved = await store.upsertWorkerCheckpoint({
        workerName,
        lastRunId: typeof body.lastRunId === 'string' ? body.lastRunId.trim() : null,
        lastSessionDate: isIsoDate(body.lastSessionDate) ? body.lastSessionDate : null,
        lastStatus,
        cursorJson: recordOrEmpty(body.cursorJson),
        lastError: typeof body.lastError === 'string' ? body.lastError.slice(0, 500) : null,
        lastStartedAt: parseOptionalDate(body.lastStartedAt),
        lastCompletedAt: parseOptionalDate(body.lastCompletedAt),
      });
      res.json({ checkpoint: saved });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to save worker checkpoint';
      res.status(500).json({ error: message });
    }
  });

  return router;
}

export const aimiStoreRouter = createAimiStoreRouter();

