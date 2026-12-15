import { Injectable } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import type { AccessTokenClaims, Portal, SessionRow } from "@mashkoor/shared";
import type { Prisma, User } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { AppConfig } from "../config/app-config.service";
import { describeDevice } from "../http/device";
import { AppError } from "../http/app-error";
import { PrismaService } from "../prisma/prisma.service";
import { AuthStateService } from "./auth-state.service";
import { hashIp, hashToken, randomToken } from "./crypto";

export interface ClientInfo {
  ip?: string;
  userAgent?: string;
}

@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly authState: AuthStateService,
  ) {}

  get accessTtlSeconds() {
    return this.config.get("JWT_ACCESS_TTL_SECONDS");
  }

  get refreshTtlMs() {
    return this.config.get("REFRESH_TOKEN_TTL_DAYS") * 24 * 60 * 60 * 1000;
  }

  hash(token: string) {
    return hashToken(token, this.config.get("TOKEN_PEPPER"));
  }

  signAccessToken(user: Pick<User, "id" | "role" | "partnerId" | "customerId">, portal: Portal, sessionId: string) {
    const claims: Omit<AccessTokenClaims, "aud" | "sub"> = {
      sid: sessionId,
      role: user.role,
      partnerId: user.partnerId,
      customerId: user.customerId,
    };
    return this.jwt.signAsync(claims, {
      secret: this.config.get("JWT_ACCESS_SECRET"),
      subject: user.id,
      audience: portal,
      expiresIn: this.accessTtlSeconds,
      algorithm: "HS256",
    });
  }

  /** Issues a new refresh token. Pass `familyId` when rotating so reuse can be detected across the chain. */
  async issueRefreshToken(userId: string, portal: Portal, client: ClientInfo, familyId: string = randomUUID(), tx: Prisma.TransactionClient = this.prisma) {
    const token = randomToken();
    await tx.refreshToken.create({
      data: {
        userId,
        portal,
        familyId,
        tokenHash: this.hash(token),
        expiresAt: new Date(Date.now() + this.refreshTtlMs),
        userAgent: client.userAgent?.slice(0, 300),
        ipHash: hashIp(client.ip, this.config.get("TOKEN_PEPPER")),
      },
    });
    return token;
  }

  /**
   * Rotates a refresh token. If a token that was already rotated is presented again, the whole
   * family is revoked — someone is replaying a stolen token.
   */
  async rotate(presented: string, portal: Portal, client: ClientInfo) {
    const record = await this.prisma.refreshToken.findUnique({ where: { tokenHash: this.hash(presented) }, include: { user: true } });

    if (!record || record.portal !== portal) throw AppError.unauthenticated();

    if (record.revokedAt) {
      await this.revokeFamily(record.familyId);
      throw AppError.unauthenticated("Your session was ended for security reasons. Please sign in again.");
    }
    if (record.expiresAt < new Date() || record.user.status !== "ACTIVE" || !(await this.authState.get(record.userId)).active) {
      await this.revokeFamily(record.familyId);
      throw AppError.unauthenticated();
    }

    // Old out and new in together, so the session is never seen with no live token. The condition guards against two tabs
    // refreshing at the same moment.
    const refreshToken = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.refreshToken.updateMany({ where: { id: record.id, revokedAt: null }, data: { revokedAt: new Date() } });
      return count === 0 ? null : this.issueRefreshToken(record.userId, portal, client, record.familyId, tx);
    });
    if (!refreshToken) {
      await this.revokeFamily(record.familyId);
      throw AppError.unauthenticated();
    }
    const accessToken = await this.signAccessToken(record.user, portal, record.familyId);
    return { user: record.user, accessToken, refreshToken };
  }

  async revoke(presented: string) {
    const record = await this.prisma.refreshToken.findUnique({ where: { tokenHash: this.hash(presented) }, select: { familyId: true } });
    if (record) await this.revokeFamily(record.familyId);
  }

  async revokeFamily(familyId: string) {
    const result = await this.prisma.refreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } });
    this.authState.invalidateSession(familyId);
    return result;
  }

  /** Where this person is signed in now, most recently used first. */
  async activeSessions(userId: string, currentId?: string): Promise<SessionRow[]> {
    const live = await this.prisma.refreshToken.findMany({ where: { userId, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" } });
    if (!live.length) return [];
    const started = await this.prisma.refreshToken.groupBy({ by: ["familyId"], where: { familyId: { in: live.map((t) => t.familyId) } }, _min: { createdAt: true } });
    const since = new Map(started.map((s) => [s.familyId, s._min.createdAt!]));
    return live.map((t) => ({
      id: t.familyId,
      device: describeDevice(t.userAgent),
      signedInAt: (since.get(t.familyId) ?? t.createdAt).toISOString(),
      lastActiveAt: t.createdAt.toISOString(),
      current: t.familyId === currentId,
    }));
  }

  /** Ends one of this person's own sessions. False when it isn't theirs or has already ended. */
  async endSession(userId: string, familyId: string) {
    if (!(await this.prisma.refreshToken.findFirst({ where: { userId, familyId, revokedAt: null }, select: { id: true } }))) return false;
    await this.revokeFamily(familyId);
    return true;
  }

  async endOtherSessions(userId: string, keepId?: string) {
    const { count } = await this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null, ...(keepId ? { familyId: { not: keepId } } : {}) }, data: { revokedAt: new Date() } });
    this.authState.invalidateSession();
    return count;
  }

  /** Makes the API re-read every account on its next request (after a partner-wide change). */
  invalidateAuthState() {
    this.authState.invalidate();
  }

  /** Ends every session of a user and makes the API re-check their account on the very next request. */
  async revokeAllForUser(userId: string) {
    const result = await this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    this.authState.invalidate(userId);
    this.authState.invalidateSession();
    return result;
  }
}
