import { Injectable } from "@nestjs/common";
import type { MySecurity, SecurityOverview } from "@mashkoor/shared";
import { AuditService } from "../audit/audit.service";
import { AppError } from "../http/app-error";
import { PrismaService } from "../prisma/prisma.service";
import type { RequestUser } from "./request-user";
import { TokenService } from "./token.service";

/** Where people are signed in: each person's own sessions, and what the administrator can end for the team. */
@Injectable()
export class SecurityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
  ) {}

  async mine(actor: RequestUser): Promise<MySecurity> {
    return { sessions: await this.tokens.activeSessions(actor.id, actor.sessionId) };
  }

  async endSession(actor: RequestUser, sessionId: string) {
    if (!(await this.tokens.endSession(actor.id, sessionId))) throw AppError.notFound("Session");
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "auth.session_ended", entityType: "User", entityId: actor.id });
  }

  async endOtherSessions(actor: RequestUser) {
    const ended = await this.tokens.endOtherSessions(actor.id, actor.sessionId);
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "auth.other_sessions_ended", entityType: "User", entityId: actor.id, after: { ended } });
    return { ended };
  }

  // ─── The administrator ────────────────────────────────────────────────────

  async overview(): Promise<SecurityOverview> {
    const [staff, live] = await Promise.all([
      this.prisma.user.findMany({ where: { type: "STAFF" }, orderBy: { name: "asc" } }),
      this.prisma.refreshToken.findMany({ where: { revokedAt: null, expiresAt: { gt: new Date() } }, select: { userId: true } }),
    ]);
    const sessions = new Map<string, number>();
    for (const { userId } of live) sessions.set(userId, (sessions.get(userId) ?? 0) + 1);
    return {
      staff: staff.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, status: u.status, sessions: sessions.get(u.id) ?? 0, lastLoginAt: u.lastLoginAt?.toISOString() ?? null })),
    };
  }

  async endAllSessions(actor: RequestUser, userId: string) {
    if (userId === actor.id) throw AppError.conflict("Use \"Sign out my other sessions\" for your own account");
    const user = await this.prisma.user.findFirst({ where: { id: userId, type: "STAFF" } });
    if (!user) throw AppError.notFound("Staff member");
    await this.tokens.revokeAllForUser(user.id);
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "security.sessions_ended", entityType: "User", entityId: user.id });
  }
}
