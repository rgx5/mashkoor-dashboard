import { CanActivate, ExecutionContext, Injectable, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { RequestUser } from "../auth/request-user";
import { AppError } from "../http/app-error";
import { AbilityFactory, type Action, type AppAbility, type AppSubjects } from "./ability.factory";

export const ABILITY_KEY = "mashkoor:ability";

/**
 * Route-level permission check, e.g. `@CheckAbility("read", "User")`.
 * Record-level conditions (own records, same partner) are enforced in services with `accessibleBy()`.
 */
export const CheckAbility = (action: Action, subject: Extract<AppSubjects, string>) => CheckAllAbilities([action, subject]);

/**
 * Several permissions at once, every one of them required. Use this rather than writing `@CheckAbility` twice: only one
 * of two stacked decorators would count.
 */
export const CheckAllAbilities = (...rules: [Action, Extract<AppSubjects, string>][]) => SetMetadata(ABILITY_KEY, rules);

@Injectable()
export class PoliciesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly abilities: AbilityFactory,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<[Action, Extract<AppSubjects, string>][]>(ABILITY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) return true;

    const req = context.switchToHttp().getRequest<{ user?: RequestUser; ability?: AppAbility }>();
    if (!req.user) throw AppError.unauthenticated();

    const ability = this.abilities.forUser(req.user);
    req.ability = ability;
    if (!required.every(([action, subject]) => ability.can(action, subject))) throw AppError.forbidden();
    return true;
  }
}
