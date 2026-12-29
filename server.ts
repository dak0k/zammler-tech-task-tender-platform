import 'reflect-metadata';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Module, NotFoundException, Param, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Request, Response } from 'express';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';

type Role = 'buyer' | 'supplier';
type User = { id: string; name: string; role: Role };
type Offer = { supplier: string; price: number; days: number; comment: string };
type Tender = {
  id: string; owner?: string; title: string; description: string; quantity: string; conditions: string;
  deadline: number; published: boolean; demoDeadlinePassed: boolean; offers: Offer[];
  decision?: { supplier: string; reason: string };
};
type Input = Record<string, unknown>;
const file = process.env.TENDER_DATA_FILE ?? 'tenders.local.json';
const demo = process.env.TENDER_DEMO === '1';
let tenders: Tender[] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
const accounts = new Map<string, { user: User; salt: Buffer; hash: Buffer }>();
for (const [id, name, role, password] of [
  ['buyer', 'Закупщик', 'buyer', process.env.TENDER_BUYER_PASSWORD ?? 'Buyer-demo-2027'],
  ['alma', 'ТОО «Алма Бумага»', 'supplier', process.env.TENDER_ALMA_PASSWORD ?? 'Alma-demo-2027'],
  ['office', 'ТОО «Офис Снаб»', 'supplier', process.env.TENDER_OFFICE_PASSWORD ?? 'Office-demo-2027'],
] as const) {
  const salt = randomBytes(16);
  accounts.set(id, { user: { id, name, role }, salt, hash: scryptSync(password, salt, 64) });
}
const sessions = new Map<string, { user: User; expires: number }>();
const sessionAge = 8 * 60 * 60 * 1000;
const closed = (tender: Tender) => tender.demoDeadlinePassed || Date.now() >= tender.deadline;
const supplierName = (id: string) => accounts.get(id)?.user.name ?? id;

function token(request: Request) {
  return /(?:^|;\s*)tender_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.cookie ?? '')?.[1];
}

function session(request: Request, role?: Role): User {
  const id = token(request);
  const current = id && sessions.get(id);
  if (!current || current.expires <= Date.now()) {
    if (id) sessions.delete(id);
    throw new UnauthorizedException('Войдите в кабинет.');
  }
  if (role && current.user.role !== role) throw new ForbiddenException('Действие недоступно для вашей роли.');
  return current.user;
}

function text(input: Input, key: string, max: number, optional = false): string {
  const raw = input?.[key];
  const value = typeof raw === 'string' ? raw.trim() : '';
  if ((!optional && !value) || value.length > max) throw new BadRequestException('Проверьте заполнение полей.');
  return value;
}

function save(tender: Tender) {
  const next = [...tenders.filter(item => item.id !== tender.id), tender];
  writeFileSync(file + '.tmp', JSON.stringify(next, null, 2), 'utf8');
  renameSync(file + '.tmp', file);
  tenders = next;
}

function find(id: string, user: User) {
  const tender = tenders.find(item => item.id === id &&
    (user.role === 'buyer' ? (item.owner ?? 'buyer') === user.id : item.published));
  if (!tender) throw new NotFoundException('Тендер не найден.');
  return tender;
}

function view(tender: Tender, user: User) {
  const { id, title, description, quantity, conditions, deadline, published, decision } = tender;
  const ended = closed(tender);
  const status = !published ? 'Черновик' : decision ? 'Завершён' :
    !ended ? 'Приём предложений' : tender.offers.length ? 'Рассмотрение' : 'Не состоялся';
  const common = { id, title, description, quantity, conditions, deadline, status, published, ended };
  if (user.role === 'buyer') {
    return {
      ...common, count: tender.offers.length, demo,
      offers: published && ended ? tender.offers.map(offer => ({ ...offer, name: supplierName(offer.supplier) })) : undefined,
      decision: decision && { name: supplierName(decision.supplier), reason: decision.reason },
    };
  }
  const offer = tender.offers.find(item => item.supplier === user.id);
  return { ...common, offer: offer && { price: offer.price, days: offer.days, comment: offer.comment,
    status: decision ? (decision.supplier === user.id ? 'Победило' : 'Не выбрано') : 'Подано' } };
}

@Controller('api')
class Api {
  @Post('login')
  login(@Body() input: Input, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const id = text(input, 'login', 50);
    const account = accounts.get(id);
    const password = input?.password;
    if (!account || typeof password !== 'string' || password.length > 256 ||
      !timingSafeEqual(account.hash, scryptSync(password, account.salt, 64))) {
      throw new UnauthorizedException('Неверный логин или пароль.');
    }
    const previous = token(request);
    if (previous) sessions.delete(previous);
    for (const [key, value] of sessions) if (value.expires <= Date.now()) sessions.delete(key);
    const key = randomBytes(32).toString('hex');
    sessions.set(key, { user: account.user, expires: Date.now() + sessionAge });
    response.cookie('tender_session', key, { httpOnly: true, sameSite: 'strict', secure: request.secure, maxAge: sessionAge, path: '/' });
    return account.user;
  }

  @Post('logout')
  logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const id = token(request);
    if (id) sessions.delete(id);
    response.clearCookie('tender_session', { path: '/' });
    return { ok: true };
  }

  @Get('me')
  me(@Req() request: Request) { return session(request); }

  @Get('tenders')
  list(@Req() request: Request) {
    const user = session(request);
    return tenders.filter(tender => user.role === 'buyer'
      ? (tender.owner ?? 'buyer') === user.id
      : tender.published && (!closed(tender) || tender.offers.some(item => item.supplier === user.id)))
      .map(tender => view(tender, user));
  }

  @Get('tenders/:id')
  detail(@Req() request: Request, @Param('id') id: string) {
    const user = session(request);
    return view(find(id, user), user);
  }

  @Post('tenders')
  create(@Req() request: Request, @Body() input: Input) {
    const user = session(request, 'buyer');
    return this.saveDraft(user, input);
  }

  @Post('tenders/:id/edit')
  edit(@Req() request: Request, @Param('id') id: string, @Body() input: Input) {
    const user = session(request, 'buyer');
    return this.saveDraft(user, input, find(id, user));
  }

  private saveDraft(user: User, input: Input, existing?: Tender) {
    if (existing?.published) throw new ConflictException('Тендер уже опубликован.');
    const date = text(input, 'deadline', 16);
    const deadline = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(date) ? Date.parse(date + '+05:00') : NaN;
    if (!Number.isFinite(deadline) || deadline <= Date.now() ||
      new Date(deadline + 18_000_000).toISOString().slice(0, 16) !== date) {
      throw new BadRequestException('Укажите срок приёма в будущем.');
    }
    const tender: Tender = {
      id: existing?.id ?? randomUUID(), owner: user.id, title: text(input, 'title', 140),
      description: text(input, 'description', 2000), quantity: text(input, 'quantity', 100),
      conditions: text(input, 'conditions', 2000), deadline, published: false, demoDeadlinePassed: false, offers: [],
    };
    save(tender);
    return view(tender, user);
  }

  @Post('tenders/:id/publish')
  publish(@Req() request: Request, @Param('id') id: string) {
    const user = session(request, 'buyer');
    const tender = find(id, user);
    if (tender.published) return view(tender, user);
    if (closed(tender)) throw new ConflictException('Укажите новый срок приёма.');
    const updated = { ...tender, published: true };
    save(updated);
    return view(updated, user);
  }

  @Post('tenders/:id/advance')
  advance(@Req() request: Request, @Param('id') id: string) {
    const user = session(request, 'buyer');
    const tender = find(id, user);
    if (!demo || !tender.published) throw new ForbiddenException('Деморежим недоступен.');
    const updated = { ...tender, demoDeadlinePassed: true };
    save(updated);
    return view(updated, user);
  }

  @Post('tenders/:id/offers')
  offer(@Req() request: Request, @Param('id') id: string, @Body() input: Input) {
    const user = session(request, 'supplier');
    const tender = find(id, user);
    if (closed(tender) || tender.offers.some(offer => offer.supplier === user.id)) {
      throw new ConflictException('Подача предложения недоступна.');
    }
    const amount = text(input, 'price', 14);
    const price = Number(amount);
    const days = Number(text(input, 'days', 8));
    if (!/^\d+(\.\d{1,2})?$/.test(amount) || price <= 0 || !Number.isSafeInteger(days) || days <= 0) {
      throw new BadRequestException('Укажите положительную цену и срок поставки.');
    }
    const offer = { supplier: user.id, price, days, comment: text(input, 'comment', 1000, true) };
    const updated = { ...tender, offers: [...tender.offers, offer] };
    save(updated);
    return view(updated, user);
  }

  @Post('tenders/:id/award')
  award(@Req() request: Request, @Param('id') id: string, @Body() input: Input) {
    const user = session(request, 'buyer');
    const tender = find(id, user);
    if (!tender.published || !closed(tender) || tender.decision) throw new ConflictException('Выбор победителя недоступен.');
    const supplier = text(input, 'supplier', 50);
    if (!tender.offers.some(offer => offer.supplier === supplier)) throw new BadRequestException('Выберите предложение.');
    const updated = { ...tender, decision: { supplier, reason: text(input, 'reason', 1000) } };
    save(updated);
    return view(updated, user);
  }
}

@Controller()
class Frontend {
  @Get(['/', '/buyer', '/buyer/*path', '/supplier', '/supplier/*path'])
  root(@Res() response: Response) {
    response.sendFile('index.html', { root: process.cwd() });
  }

  @Get('assets/app.js')
  javascript(@Res() response: Response) { response.sendFile('dist/app.js', { root: process.cwd() }); }
}

@Module({ controllers: [Api, Frontend] })
class AppModule {}

async function start() {
  const app = await NestFactory.create(AppModule);
  app.use((request: Request, response: Response, next: () => void) => {
    response.setHeader('Cache-Control', 'no-store');
    if (request.method === 'POST' && !request.is('application/json')) {
      response.status(415).json({ message: 'Ожидается JSON.' });
      return;
    }
    next();
  });
  await app.listen(Number(process.env.TENDER_PORT ?? 3000), '127.0.0.1');
}

void start();
