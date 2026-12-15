import { randomUUID } from 'node:crypto';
import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';

import {
  AGENT_EVENT_MAX_AGE_MS,
  agentLifecycleEventSchema,
  type AgentLifecycleEventV1,
  canonicalAgentMetadataSchema,
  shadowAttentionPolicySchema,
} from '@ateva/agent-protocol';

import { backgroundJobsEnabled } from '../common/utils/background-jobs';
import { acquireCronLease } from '../common/utils/cron-lease';
import { envNumber } from '../common/utils/env-number';
import { PrismaService } from '../config/prisma.service';
import { AttentionShadowFactService } from './attention-shadow-fact.service';
import { buildShadowSessionFact } from './attention-shadow-facts';

const DEFAULT_INTERVAL_MS = 15 * 60 * 1000;
const MIN_INTERVAL_MS = 60 * 1000;
const MAX_INTERVAL_MS = 24 * 60 * 60 * 1000;

export type AttentionShadowFactRunResult = {
  scanned: number;
  created: number;
  duplicates: number;
  skipped: number;
  errors: number;
  financialSideEffects: false;
};

export type AttentionShadowFactJobStatus = {
  configured: boolean;
  enabled: boolean;
  running: boolean;
  lastRunStatus: 'never' | 'running' | 'completed' | 'failed';
  lastStartedAt: string | null;
  lastCompletedAt: string | null;
  lastFailureAt: string | null;
  lastResult: AttentionShadowFactRunResult | null;
};

/**
 * Materializes completed, policy-bound agent sessions into immutable shadow
 * facts. It is intentionally opt-in: without an operator-managed
 * `ATTENTION_SHADOW_PSEUDONYM_KEY`, the job does no work. That prevents raw
 * identifiers or an accidental development key from entering the dataset.
 */
@Injectable()
export class AttentionShadowFactCron implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(AttentionShadowFactCron.name);
  private readonly ownerId = randomUUID();
  private readonly intervalMs = envNumber(
    'ATTENTION_SHADOW_FACT_INTERVAL_MS',
    DEFAULT_INTERVAL_MS,
    MIN_INTERVAL_MS,
    MAX_INTERVAL_MS,
  );
  private intervalId?: NodeJS.Timeout;
  private running = false;
  private enabled = false;
  private lastRunStatus: AttentionShadowFactJobStatus['lastRunStatus'] = 'never';
  private lastStartedAt: string | null = null;
  private lastCompletedAt: string | null = null;
  private lastFailureAt: string | null = null;
  private lastResult: AttentionShadowFactRunResult | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly facts: AttentionShadowFactService,
  ) {}

  onApplicationBootstrap(): void {
    if (!backgroundJobsEnabled()) return;
    if (!process.env.ATTENTION_SHADOW_PSEUDONYM_KEY?.trim()) {
      this.logger.warn('Shadow fact materialization disabled: pseudonym key is not configured');
      return;
    }
    this.enabled = true;
    void this.tick().catch((error: unknown) => {
      this.logger.error('Initial shadow fact materialization failed', error);
    });
    this.intervalId = setInterval(() => {
      void this.tick().catch((error: unknown) => {
        this.logger.error('Shadow fact materialization failed', error);
      });
    }, this.intervalMs);
    this.intervalId.unref?.();
  }

  onModuleDestroy(): void {
    if (this.intervalId) clearInterval(this.intervalId);
    this.enabled = false;
  }

  getStatus(): AttentionShadowFactJobStatus {
    return {
      configured: Boolean(process.env.ATTENTION_SHADOW_PSEUDONYM_KEY?.trim()),
      enabled: this.enabled,
      running: this.running,
      lastRunStatus: this.lastRunStatus,
      lastStartedAt: this.lastStartedAt,
      lastCompletedAt: this.lastCompletedAt,
      lastFailureAt: this.lastFailureAt,
      lastResult: this.lastResult ? { ...this.lastResult } : null,
    };
  }

  async tick(): Promise<AttentionShadowFactRunResult> {
    if (this.running) return emptyResult();
    const pseudonymKey = process.env.ATTENTION_SHADOW_PSEUDONYM_KEY?.trim();
    if (!pseudonymKey) return emptyResult();

    this.running = true;
    let leaseAcquired = false;
    try {
      leaseAcquired = await acquireCronLease(
        this.prisma,
        'attention-shadow-fact',
        this.ownerId,
        Math.max(this.intervalMs * 2, 60_000),
      );
      if (!leaseAcquired) return emptyResult();

      this.lastRunStatus = 'running';
      this.lastStartedAt = new Date().toISOString();
      const result = emptyResult();
      const sessions = await this.prisma.agentSession.findMany({
        where: {
          status: { in: ['ended', 'abandoned'] },
          // Wait for session finality before freezing an immutable fact.
          // Ingestion still accepts offline lifecycle events up to
          // AGENT_EVENT_MAX_AGE_MS stale, so a session that ended moments ago
          // may still receive earlier-in-the-session events. Once endedAt is
          // older than that bound, every event that can still pass timestamp
          // validation necessarily occurred after the session ended, and the
          // lifecycle hardening already rejects post-terminal events from
          // extending a fact. Selecting on this watermark (rather than
          // selecting then skipping) keeps a bounded batch from stalling on
          // not-yet-final sessions.
          endedAt: { not: null, lte: new Date(Date.now() - AGENT_EVENT_MAX_AGE_MS) },
          // Do not spend the bounded batch on sessions that have already been
          // materialized or lack a shadow policy assignment (prevents unassigned
          // legacy/error rows from starving policy-bound sessions).
          shadowFact: null,
          policyAssignment: { isNot: null },
        },
        orderBy: [{ endedAt: 'asc' }, { id: 'asc' }],
        take: 100,
        select: {
          id: true,
          userId: true,
          deviceId: true,
          provider: true,
          integrationMode: true,
          startedAt: true,
          endedAt: true,
        },
      });
      result.scanned = sessions.length;

      for (const session of sessions) {
        const [existingFact, assignment] = await Promise.all([
          this.prisma.attentionSessionFact.findUnique({
            where: { sessionId: session.id },
            select: { id: true },
          }),
          this.prisma.attentionSessionPolicyAssignment.findUnique({
            where: { sessionId: session.id },
            select: {
              policy: {
                select: {
                  version: true,
                  status: true,
                  alphaPpm: true,
                  passiveCapRatioPpm: true,
                  passiveSessionCapMs: true,
                  minimumQualifiedMs: true,
                },
              },
            },
          }),
        ]);

        if (!session.endedAt || existingFact || !assignment) {
          result.skipped++;
          continue;
        }
        try {
          const storedEvents = await this.prisma.agentLifecycleEvent.findMany({
            where: { sessionId: session.id },
            orderBy: [{ occurredAt: 'asc' }, { sequence: 'asc' }, { eventId: 'asc' }],
            select: {
              schemaVersion: true,
              eventId: true,
              idempotencyKey: true,
              environmentId: true,
              eventType: true,
              sourceType: true,
              confidence: true,
              occurredAt: true,
              sequence: true,
              correlationId: true,
              causationId: true,
              adapterVersion: true,
              clientVersion: true,
              metadata: true,
            },
          });
          const events = storedEvents.map((event) => toCanonicalEvent(event, session));
          const policy = shadowAttentionPolicySchema.parse({
            version: assignment.policy.version,
            status: assignment.policy.status,
            alphaPpm: assignment.policy.alphaPpm,
            passiveCapRatioPpm: assignment.policy.passiveCapRatioPpm,
            passiveSessionCapMs: assignment.policy.passiveSessionCapMs,
            minimumQualifiedMs: assignment.policy.minimumQualifiedMs,
          });
          const built = buildShadowSessionFact({
            sessionId: session.id,
            userId: session.userId,
            deviceId: session.deviceId,
            pseudonymKey,
            environmentKind: resolveEnvironmentKind(),
            environmentId: events[0]?.environmentId ?? 'unknown',
            provider: session.provider,
            integrationMode: session.integrationMode,
            events,
            policy,
            startedAt: session.startedAt,
            endedAt: session.endedAt,
          });
          const persisted = await this.facts.persist(session.id, built.fact);
          if (persisted.status === 'created') result.created++;
          else result.duplicates++;
        } catch (error: unknown) {
          result.errors++;
          this.logger.error(
            'Failed to materialize one shadow session fact',
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      this.lastRunStatus = 'completed';
      this.lastCompletedAt = new Date().toISOString();
      this.lastResult = { ...result };
      return result;
    } catch (error: unknown) {
      if (leaseAcquired) {
        this.lastRunStatus = 'failed';
        this.lastFailureAt = new Date().toISOString();
        this.lastCompletedAt = this.lastFailureAt;
        this.lastResult = null;
      }
      throw error;
    } finally {
      this.running = false;
    }
  }
}

function toCanonicalEvent(
  event: {
    schemaVersion: number;
    eventId: string;
    idempotencyKey: string;
    environmentId: string;
    eventType: string;
    sourceType: string;
    confidence: number;
    occurredAt: Date;
    sequence: number | null;
    correlationId: string;
    causationId: string | null;
    adapterVersion: string;
    clientVersion: string;
    metadata: unknown;
  },
  session: { provider: string; integrationMode: string; deviceId: string },
): AgentLifecycleEventV1 {
  return agentLifecycleEventSchema.parse({
    schemaVersion: event.schemaVersion,
    eventId: event.eventId,
    idempotencyKey: event.idempotencyKey,
    environmentKind: resolveEnvironmentKind(),
    environmentId: event.environmentId,
    installationId: 'server-reconstructed-installation',
    deviceId: session.deviceId,
    provider: session.provider,
    integrationMode: session.integrationMode,
    eventType: event.eventType,
    sourceType: event.sourceType,
    confidence: event.confidence,
    occurredAt: event.occurredAt.toISOString(),
    ...(event.sequence === null ? {} : { sequence: event.sequence }),
    correlationId: event.correlationId,
    ...(event.causationId ? { causationId: event.causationId } : {}),
    adapterVersion: event.adapterVersion,
    clientVersion: event.clientVersion,
    metadata: canonicalAgentMetadataSchema.parse(event.metadata),
  });
}

function resolveEnvironmentKind(): AgentLifecycleEventV1['environmentKind'] {
  const value = process.env.ATEVA_ENVIRONMENT_KIND;
  return value === 'development' ||
    value === 'test' ||
    value === 'sandbox' ||
    value === 'staging' ||
    value === 'production'
    ? value
    : 'development';
}

function emptyResult(): AttentionShadowFactRunResult {
  return {
    scanned: 0,
    created: 0,
    duplicates: 0,
    skipped: 0,
    errors: 0,
    financialSideEffects: false,
  };
}
