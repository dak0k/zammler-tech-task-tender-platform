import {
  Body, Controller, Get, Injectable, Module, Post, Req, Res, UnauthorizedException,
  ForbiddenException, SetMetadata, createParamDecorator, UseGuards,
  type CanActivate, type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import type { Role, User } from '../contracts';

const cookieName = 'tender_session';
const sessionAge = 8 * 60 * 60 * 1000;
const cookieOptions = { httpOnly: true, sameSite: 'strict', path: '/' } as const;
const requiredRole = Symbol('requiredRole');
export const RequireRole = (role: Role) => SetMetadata(requiredRole, role);

type SessionRequest = Request & { user?: User };
type Credentials = { salt: Buffer; hash: Buffer };

function credentials(password: string): Credentials {
  const salt = randomBytes(16);
  return { salt, hash: scryptSync(password, salt, 64) };
}

function sessionToken(request: Request) {
  return /(?:^|;\s*)tender_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.cookie ?? '')?.[1];
}

export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext) => {
  const user = context.switchToHttp().getRequest<SessionRequest>().user;
  if (!user) throw new UnauthorizedException('Войдите в кабинет.');
  return user;
});

@Injectable()
export class AuthService {
  private readonly accounts = new Map<string, { user: User; credentials: Credentials }>();
  private readonly sessions = new Map<string, { user: User; expires: number }>();
  private readonly unknownAccount = credentials(randomBytes(32).toString('hex'));

  constructor() {
    this.addAccount('buyer', 'Закупщик', 'buyer', process.env.TENDER_BUYER_PASSWORD ?? 'Buyer-demo-2027');
    this.addAccount('alma', 'ТОО «Алма Бумага»', 'supplier', process.env.TENDER_ALMA_PASSWORD ?? 'Alma-demo-2027');
    this.addAccount('office', 'ТОО «Офис Снаб»', 'supplier', process.env.TENDER_OFFICE_PASSWORD ?? 'Office-demo-2027');
  }

  private addAccount(id: string, name: string, role: Role, password: string) {
    this.accounts.set(id, { user: { id, name, role }, credentials: credentials(password) });
  }

  displayName(id: string) {
    return this.accounts.get(id)?.user.name ?? id;
  }

  async authenticate(input: unknown): Promise<User> {
    const body = input as { login?: unknown; password?: unknown } | undefined;
    if (typeof body?.login !== 'string' || body.login.length > 50 ||
      typeof body.password !== 'string' || body.password.length > 256) {
      throw new UnauthorizedException('Неверный логин или пароль.');
    }
    const account = this.accounts.get(body.login.trim());
    const { salt, hash } = account?.credentials ?? this.unknownAccount;
    const password = body.password;
    const actual = await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 64, (error, key) => error ? reject(error) : resolve(key));
    });
    if (!timingSafeEqual(hash, actual) || !account) {
      throw new UnauthorizedException('Неверный логин или пароль.');
    }
    return account.user;
  }

  createSession(user: User) {
    const now = Date.now();
    for (const [key, value] of this.sessions) {
      if (value.expires <= now) this.sessions.delete(key);
    }
    const key = randomBytes(32).toString('hex');
    this.sessions.set(key, { user, expires: now + sessionAge });
    return key;
  }

  revoke(key?: string) {
    if (key) this.sessions.delete(key);
  }

  getUser(key?: string): User {
    const session = key ? this.sessions.get(key) : undefined;
    if (!session || session.expires <= Date.now()) {
      this.revoke(key);
      throw new UnauthorizedException('Войдите в кабинет.');
    }
    return session.user;
  }
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly auth: AuthService, private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<SessionRequest>();
    const user = this.auth.getUser(sessionToken(request));
    const role = this.reflector.getAllAndOverride<Role>(requiredRole, [context.getHandler(), context.getClass()]);
    if (role && user.role !== role) throw new ForbiddenException('Действие недоступно для вашей роли.');
    request.user = user;
    return true;
  }
}

@Controller('api')
class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login')
  async login(@Body() input: unknown, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const user = await this.auth.authenticate(input);
    this.auth.revoke(sessionToken(request));
    response.cookie(cookieName, this.auth.createSession(user), {
      ...cookieOptions, secure: request.secure, maxAge: sessionAge,
    });
    return user;
  }

  @Post('logout')
  logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    this.auth.revoke(sessionToken(request));
    response.clearCookie(cookieName, { ...cookieOptions, secure: request.secure });
    return { ok: true };
  }

  @Get('me')
  @UseGuards(SessionGuard)
  me(@CurrentUser() user: User) {
    return user;
  }
}

@Module({ controllers: [AuthController], providers: [AuthService, SessionGuard], exports: [AuthService, SessionGuard] })
export class AuthModule {}
