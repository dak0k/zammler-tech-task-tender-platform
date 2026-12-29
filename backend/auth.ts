import {
  BadRequestException, Body, ConflictException, Controller, Get, Injectable, Module,
  NotFoundException, Param, Post, Req, Res, UnauthorizedException,
  ForbiddenException, SetMetadata, createParamDecorator, UseGuards,
  type CanActivate, type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import type { Role, SupplierAccount, User } from '../contracts';
import { Storage, StorageModule } from './storage';

const cookieName = 'tender_session';
const sessionAge = 8 * 60 * 60 * 1000;
const cookieOptions = { httpOnly: true, sameSite: 'strict', path: '/' } as const;
const requiredRole = Symbol('requiredRole');
export const RequireRole = (role: Role) => SetMetadata(requiredRole, role);

type SessionRequest = Request & { user?: User };
type Credentials = { salt: Buffer; hash: Buffer };
type StoredAccount = { id: string; name: string; salt: string; hash: string };
type AccountState = { added: StoredAccount[]; disabled: string[] };
const accountsFile = process.env.TENDER_ACCOUNTS_FILE ?? (process.env.TENDER_DATA_FILE ?? 'tenders.local.json') + '.accounts.json';
const initialAccounts: AccountState = { added: [], disabled: [] };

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

  constructor(private readonly storage: Storage) {
    this.addAccount('buyer', 'Закупщик', 'buyer', process.env.TENDER_BUYER_PASSWORD ?? 'Buyer-demo-2027');
    this.addAccount('alma', 'ТОО «Алма Бумага»', 'supplier', process.env.TENDER_ALMA_PASSWORD ?? 'Alma-demo-2027');
    this.addAccount('office', 'ТОО «Офис Снаб»', 'supplier', process.env.TENDER_OFFICE_PASSWORD ?? 'Office-demo-2027');
  }

  private addAccount(id: string, name: string, role: Role, password: string) {
    this.accounts.set(id, { user: { id, name, role }, credentials: credentials(password) });
  }

  private readAccounts() {
    return this.storage.read('accounts', accountsFile, initialAccounts);
  }

  async names() {
    const state = await this.readAccounts();
    return new Map([...Array.from(this.accounts, ([id, account]) => [id, account.user.name] as const),
      ...state.added.map(account => [account.id, account.name] as const)]);
  }

  private listFrom(state: AccountState): SupplierAccount[] {
    return [...Array.from(this.accounts.values(), account => account.user).filter(user => user.role === 'supplier'), ...state.added]
      .map(({ id, name }) => ({ id, name, disabled: state.disabled.includes(id) }));
  }

  async list() {
    return this.listFrom(await this.readAccounts());
  }

  async add(input: unknown) {
    const body = input as { login?: unknown; name?: unknown; password?: unknown } | undefined;
    const id = typeof body?.login === 'string' ? body.login.trim().toLowerCase() : '';
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const password = body?.password;
    if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(id) || !name || name.length > 140 ||
        typeof password !== 'string' || password.length < 12 || password.length > 256) {
      throw new BadRequestException('Проверьте название, латинский логин и пароль от 12 символов.');
    }
    const salt = randomBytes(16);
    const hash = await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 64, (error, key) => error ? reject(error) : resolve(key));
    });
    return this.storage.update('accounts', accountsFile, initialAccounts, state => {
      if (this.accounts.has(id) || state.added.some(account => account.id === id)) {
        throw new ConflictException('Этот логин уже используется.');
      }
      const next = { ...state, added: [...state.added, { id, name, salt: salt.toString('hex'), hash: hash.toString('hex') }] };
      return { state: next, result: this.listFrom(next) };
    });
  }

  async setEnabled(id: string, enabled: boolean) {
    const accounts = await this.storage.update('accounts', accountsFile, initialAccounts, state => {
      if (!this.listFrom(state).some(account => account.id === id)) throw new NotFoundException('Поставщик не найден.');
      const disabled = state.disabled.filter(account => account !== id);
      if (!enabled) disabled.push(id);
      const next = { ...state, disabled };
      return { state: next, result: this.listFrom(next) };
    });
    if (!enabled) {
      for (const [key, session] of this.sessions) {
        if (session.user.id === id) this.sessions.delete(key);
      }
    }
    return accounts;
  }

  async authenticate(input: unknown): Promise<User> {
    const body = input as { login?: unknown; password?: unknown } | undefined;
    if (typeof body?.login !== 'string' || body.login.length > 50 ||
      typeof body.password !== 'string' || body.password.length > 256) {
      throw new UnauthorizedException('Неверный логин или пароль.');
    }
    const id = body.login.trim().toLowerCase();
    const state = await this.readAccounts();
    const stored = state.added.find(account => account.id === id);
    const account = stored ? {
      user: { id, name: stored.name, role: 'supplier' as const },
      credentials: { salt: Buffer.from(stored.salt, 'hex'), hash: Buffer.from(stored.hash, 'hex') },
    } : this.accounts.get(id);
    const { salt, hash } = account?.credentials ?? this.unknownAccount;
    const password = body.password;
    const actual = await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 64, (error, key) => error ? reject(error) : resolve(key));
    });
    if (!timingSafeEqual(hash, actual) || !account || state.disabled.includes(id)) {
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

  async getUser(key?: string): Promise<User> {
    const session = key ? this.sessions.get(key) : undefined;
    if (!session || session.expires <= Date.now()) {
      this.revoke(key);
      throw new UnauthorizedException('Войдите в кабинет.');
    }
    if (session.user.role === 'supplier' && (await this.readAccounts()).disabled.includes(session.user.id)) {
      this.revoke(key);
      throw new UnauthorizedException('Учётная запись отключена.');
    }
    return session.user;
  }
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly auth: AuthService, private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<SessionRequest>();
    const user = await this.auth.getUser(sessionToken(request));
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

  @Get('suppliers')
  @RequireRole('buyer')
  @UseGuards(SessionGuard)
  suppliers() { return this.auth.list(); }

  @Post('suppliers')
  @RequireRole('buyer')
  @UseGuards(SessionGuard)
  createSupplier(@Body() input: unknown) { return this.auth.add(input); }

  @Post('suppliers/:id/access')
  @RequireRole('buyer')
  @UseGuards(SessionGuard)
  supplierAccess(@Param('id') id: string, @Body() input: { enabled?: unknown } | undefined) {
    if (typeof input?.enabled !== 'boolean') throw new BadRequestException('Укажите состояние доступа.');
    return this.auth.setEnabled(id, input.enabled);
  }
}

@Module({ imports: [StorageModule], controllers: [AuthController], providers: [AuthService, SessionGuard], exports: [AuthService, SessionGuard] })
export class AuthModule {}
