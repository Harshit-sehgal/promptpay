import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';

import { Prisma, UserRole, UserStatus } from '@ateva/db';

import { AuditService } from '../audit/audit.service';
import { isActiveAccountStatus } from '../common/utils/account-status';
import { parseEnumQuery } from '../common/utils/enum-query';
import { PrismaService } from '../config/prisma.service';
import { DeveloperService } from '../developer/developer.service';
import { AdminService } from './admin.service';

export class AdminUsersTrait {
  declare prisma: PrismaService;
  declare audit: AuditService;
  declare developerService: DeveloperService;

  async getUsers(params: { status?: string; role?: string; search?: string }) {
    const where: Prisma.UserWhereInput = {};
    const status = parseEnumQuery(params.status, Object.values(UserStatus), 'status');
    const role = parseEnumQuery(params.role, Object.values(UserRole), 'role');
    if (status) where.status = status;
    if (role) where.role = role;
    if (params.search)
      where.OR = [
        { email: { contains: params.search, mode: 'insensitive' } },
        { name: { contains: params.search, mode: 'insensitive' } },
      ];
    const users = await this.prisma.user.findMany({
      where,
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        status: true,
        trustLevel: true,
        country: true,
        createdAt: true,
        trustScore: { select: { score: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    // Attach the open fraud-flag count per user so the admin ops view can triage
    // accounts with active flags without a separate round-trip per row.
    const openFlags = await this.prisma.fraudFlag.groupBy({
      by: ['userId'],
      where: { status: 'open', userId: { in: users.map((u) => u.id) } },
      _count: { _all: true },
    });
    const openFlagsByUser = new Map(openFlags.map((f) => [f.userId, f._count._all]));
    return users.map(({ trustScore, ...u }) => ({
      ...u,
      trustScore: trustScore?.score ?? null,
      openFlags: openFlagsByUser.get(u.id) ?? 0,
    }));
  }

  /**
   * Admin-initiated account erasure (right-to-be-forgotten / ToS termination).
   * Reuses the developer self-deletion path (anonymize PII, revoke sessions &
   * API keys) but logs the action under the admin actor so the forensic trail
   * is separate from the (now-anonymized) subject row.
   */
  async eraseUser(actorId: string, actorRole: string, targetUserId: string) {
    const target = await this.prisma.user.findUnique({ where: { id: targetUserId } });
    if (!target) throw new BadRequestException('Target user not found');
    if (target.status === 'deleted') {
      throw new ConflictException('Cannot change the status of an erased account');
    }
    if (target.id === actorId) {
      throw new BadRequestException('Cannot erase your own admin account');
    }
    if (target.role === 'super_admin') {
      throw new BadRequestException('Cannot erase a super-admin account');
    }
    if (target.role === 'admin' && actorRole !== 'super_admin') {
      throw new ForbiddenException('Only a super-admin can erase an admin account');
    }
    await this.developerService.deleteAccount(targetUserId, {
      auditActor: {
        actorId,
        actorRole,
        action: 'admin_erased_user',
      },
    });
    return { erased: true, userId: targetUserId };
  }

  async setUserStatus(actorId: string, actorRole: string, targetUserId: string, status: string) {
    if (!AdminService.ALLOWED_ADMIN_STATUSES.includes(status as UserStatus)) {
      throw new BadRequestException(`Invalid target status: ${status}`);
    }
    const target = await this.prisma.user.findUnique({ where: { id: targetUserId } });
    if (!target) throw new BadRequestException('Target user not found');
    if (target.status === 'deleted') {
      throw new ConflictException('Cannot change the status of an erased account');
    }
    if (target.role === 'super_admin') {
      throw new BadRequestException('Cannot change the status of a super-admin account');
    }
    if (target.role === 'admin' && actorRole !== 'super_admin') {
      throw new ForbiddenException('Only a super-admin can change the status of an admin account');
    }
    if (target.id === actorId && !isActiveAccountStatus(status)) {
      throw new BadRequestException('Cannot restrict or ban your own account');
    }
    // Never hand credential columns (password hash, 2FA secret and backup
    // codes) back to the client: return only the public profile fields.
    const publicFields = { id: true, email: true, name: true, role: true, status: true } as const;
    if (target.status === status) {
      const { id, email, name, role } = target;
      return { id, email, name, role, status: target.status };
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: targetUserId },
        data: { status: status as UserStatus },
        select: publicFields,
      });
      if (!isActiveAccountStatus(status)) {
        await tx.session.updateMany({
          where: { userId: targetUserId, revoked: false },
          data: { revoked: true },
        });
        await tx.apiKey.updateMany({
          where: { ownerId: targetUserId, isActive: true },
          data: { isActive: false },
        });
      }
      await this.audit.logStrict(
        {
          actorId,
          actorRole,
          action: 'admin_set_user_status',
          targetType: 'user',
          targetId: targetUserId,
          beforeSnap: { status: target.status },
          afterSnap: { status },
        },
        tx,
      );
      return updated;
    });
  }
}
