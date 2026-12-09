import { ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';

import { AGENT_EVENT_MAX_AGE_MS } from '@ateva/agent-protocol';

import { PrismaService } from '../config/prisma.service';
import {
  AttentionShadowFactCron,
  type AttentionShadowFactJobStatus,
} from './attention-shadow-fact.cron';

export type AttentionShadowAdminSnapshot = {
  generatedAt: string;
  facts: {
    total: number;
    unverified: number;
    verified: number;
    unknownRisk: number;
  };
  policies: readonly {
    version: number;
    status: string;
    effectiveAt: string;
    retiredAt: string | null;
  }[];
  models: readonly {
    modelId: string;
    modelVersion: string;
    modelFamily: string;
    status: string;
    artifactDigest: string;
  }[];
  experiments: readonly {
    experimentId: string;
    status: string;
    assignmentUnit: string | null;
    assignmentCount: number;
    outcomeCount: number;
  }[];
  materializer: AttentionShadowFactJobStatus & {
    pendingSessions: number;
  };
  financialSideEffects: false;
};

/** Read-only shadow observability plus explicit operator freeze controls. */
@Injectable()
export class AttentionShadowAdminService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly factCron?: AttentionShadowFactCron,
  ) {}

  async snapshot(): Promise<AttentionShadowAdminSnapshot> {
    const [
      facts,
      unverified,
      verified,
      unknownRisk,
      pendingSessions,
      policies,
      models,
      experiments,
    ] = await Promise.all([
      this.prisma.attentionSessionFact.count(),
      this.prisma.attentionSessionFact.count({ where: { attestationStatus: 'unverified' } }),
      this.prisma.attentionSessionFact.count({ where: { attestationStatus: 'verified' } }),
      this.prisma.attentionSessionFact.count({ where: { fraudRiskStatus: 'unknown' } }),
      // Mirror the materializer's own selection predicate so the count means
      // "sessions the next tick can actually process": a session without a
      // policy assignment is skipped by design (created before an eligible
      // policy existed), and one still inside the late-arrival finality
      // watermark is deliberately not frozen yet. Counting either would make
      // pending look permanently backlogged.
      this.prisma.agentSession.count({
        where: {
          status: { in: ['ended', 'abandoned'] },
          endedAt: { not: null, lte: new Date(Date.now() - AGENT_EVENT_MAX_AGE_MS) },
          shadowFact: null,
          policyAssignment: { isNot: null },
        },
      }),
      this.prisma.attentionPricingPolicy.findMany({
        orderBy: { version: 'desc' },
        select: { version: true, status: true, effectiveAt: true, retiredAt: true },
      }),
      this.prisma.attentionModelArtifact.findMany({
        orderBy: { trainedAt: 'desc' },
        select: {
          modelId: true,
          modelVersion: true,
          modelFamily: true,
          status: true,
          artifactDigest: true,
        },
      }),
      this.prisma.attentionExperiment.findMany({
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          status: true,
          assignmentUnit: true,
          _count: { select: { assignments: true, outcomes: true } },
        },
      }),
    ]);

    return {
      generatedAt: new Date().toISOString(),
      facts: { total: facts, unverified, verified, unknownRisk },
      policies: policies.map((policy) => ({
        version: policy.version,
        status: policy.status,
        effectiveAt: policy.effectiveAt.toISOString(),
        retiredAt: policy.retiredAt?.toISOString() ?? null,
      })),
      models: models.map((model) => ({
        modelId: model.modelId,
        modelVersion: model.modelVersion,
        modelFamily: model.modelFamily,
        status: model.status,
        artifactDigest: model.artifactDigest,
      })),
      experiments: experiments.map((experiment) => ({
        experimentId: experiment.id,
        status: experiment.status,
        assignmentUnit: experiment.assignmentUnit,
        assignmentCount: experiment._count.assignments,
        outcomeCount: experiment._count.outcomes,
      })),
      materializer: {
        ...(this.factCron?.getStatus() ?? emptyFactJobStatus()),
        pendingSessions,
      },
      financialSideEffects: false,
    };
  }

  async freezePolicy(version: number, operatorId: string, reason?: string) {
    assertOperatorReason(operatorId, reason);
    const policy = await this.prisma.attentionPricingPolicy.findUnique({
      where: { version },
      select: { id: true, version: true, status: true },
    });
    if (!policy) throw new NotFoundException('Attention policy was not found');
    if (policy.status === 'active' || policy.status === 'canary') {
      throw new ConflictException('Live/canary attention policies require the Wave 6 release gate');
    }
    if (policy.status === 'revoked') {
      return { status: 'already_frozen' as const, version, financialSideEffects: false as const };
    }
    if (!['draft', 'shadow', 'experiment'].includes(policy.status)) {
      throw new ConflictException('Only draft, shadow, and experiment policies may be frozen here');
    }
    // Compare-and-set on the status checked above, so a policy promoted to
    // canary/active in between is never revoked past the release gate.
    const frozen = await this.prisma.attentionPricingPolicy.updateMany({
      where: { id: policy.id, status: policy.status },
      data: { status: 'revoked', retiredAt: new Date() },
    });
    if (frozen.count === 0) {
      throw new ConflictException('Attention policy changed while it was being frozen; retry');
    }
    return { status: 'frozen' as const, version, financialSideEffects: false as const };
  }

  async freezeModel(modelId: string, modelVersion: string, operatorId: string, reason?: string) {
    assertOperatorReason(operatorId, reason);
    const model = await this.prisma.attentionModelArtifact.findUnique({
      where: { modelId_modelVersion: { modelId, modelVersion } },
      select: { id: true, status: true },
    });
    if (!model) throw new NotFoundException('Attention model was not found');
    if (model.status === 'approved') {
      throw new ConflictException('Approved model changes require the model promotion gate');
    }
    if (model.status === 'revoked') {
      return {
        status: 'already_frozen' as const,
        modelId,
        modelVersion,
        financialSideEffects: false as const,
      };
    }
    if (!['candidate', 'shadow'].includes(model.status)) {
      throw new ConflictException('Only candidate and shadow models may be frozen here');
    }
    const frozen = await this.prisma.attentionModelArtifact.updateMany({
      where: { id: model.id, status: model.status },
      data: { status: 'revoked' },
    });
    if (frozen.count === 0) {
      throw new ConflictException('Attention model changed while it was being frozen; retry');
    }
    return {
      status: 'frozen' as const,
      modelId,
      modelVersion,
      financialSideEffects: false as const,
    };
  }
}

function assertOperatorReason(operatorId: string, reason?: string): void {
  if (!operatorId) throw new Error('operatorId is required');
  if (reason !== undefined && (reason.length === 0 || reason.length > 500)) {
    throw new Error('freeze reason must be bounded when supplied');
  }
}

function emptyFactJobStatus(): AttentionShadowFactJobStatus {
  return {
    configured: false,
    enabled: false,
    running: false,
    lastRunStatus: 'never',
    lastStartedAt: null,
    lastCompletedAt: null,
    lastFailureAt: null,
    lastResult: null,
  };
}
