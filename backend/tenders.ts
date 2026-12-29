import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Injectable, Module, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { TenderBase, TenderView, User } from '../contracts';
import { AuthModule, AuthService, CurrentUser, RequireRole, SessionGuard } from './auth';

type Offer = { supplier: string; price: number; days: number; comment: string };
type Tender = {
  id: string; owner?: string; title: string; description: string; quantity: string; conditions: string;
  deadline: number; published: boolean; demoDeadlinePassed: boolean; offers: Offer[];
  decision?: { supplier: string; reason: string };
};
type Input = Record<string, unknown>;
const file = process.env.TENDER_DATA_FILE ?? 'tenders.local.json';
const demo = process.env.TENDER_DEMO === '1';
const closed = (tender: Tender) => tender.demoDeadlinePassed || Date.now() >= tender.deadline;

function text(input: Input, key: string, max: number, optional = false): string {
  const raw = input?.[key];
  const value = typeof raw === 'string' ? raw.trim() : '';
  if ((!optional && !value) || value.length > max) throw new BadRequestException('Проверьте заполнение полей.');
  return value;
}

@Injectable()
class TenderService {
  private tenders: Tender[] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];

  constructor(private readonly auth: AuthService) {}

  private save(tender: Tender) {
    const next = [...this.tenders.filter(item => item.id !== tender.id), tender];
    writeFileSync(file + '.tmp', JSON.stringify(next, null, 2), 'utf8');
    renameSync(file + '.tmp', file);
    this.tenders = next;
  }

  private find(id: string, user: User) {
    const tender = this.tenders.find(item => item.id === id &&
      (user.role === 'buyer' ? (item.owner ?? 'buyer') === user.id : item.published));
    if (!tender) throw new NotFoundException('Тендер не найден.');
    return tender;
  }

  private view(tender: Tender, user: User): TenderView {
    const { id, title, description, quantity, conditions, deadline, published, decision } = tender;
    const ended = closed(tender);
    const status = !published ? 'Черновик' : decision ? 'Завершён' :
      !ended ? 'Приём предложений' : tender.offers.length ? 'Рассмотрение' : 'Не состоялся';
    const common: TenderBase = { id, title, description, quantity, conditions, deadline, status, published, ended };
    if (user.role === 'buyer') {
      return {
        ...common, audience: 'buyer', count: tender.offers.length, demo,
        offers: published && ended ? tender.offers.map(offer => ({ ...offer, name: this.auth.displayName(offer.supplier) })) : undefined,
        decision: decision && { name: this.auth.displayName(decision.supplier), reason: decision.reason },
      };
    }
    const offer = tender.offers.find(item => item.supplier === user.id);
    return { ...common, audience: 'supplier', offer: offer && { price: offer.price, days: offer.days, comment: offer.comment,
      status: decision ? (decision.supplier === user.id ? 'Победило' : 'Не выбрано') : 'Подано' } };
  }

  list(user: User) {
    return this.tenders.filter(tender => user.role === 'buyer'
      ? (tender.owner ?? 'buyer') === user.id
      : tender.published && (!closed(tender) || tender.offers.some(item => item.supplier === user.id)))
      .map(tender => this.view(tender, user));
  }

  detail(user: User, id: string) {
    return this.view(this.find(id, user), user);
  }

  create(user: User, input: Input) {
    return this.saveDraft(user, input);
  }

  edit(user: User, id: string, input: Input) {
    return this.saveDraft(user, input, this.find(id, user));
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
    this.save(tender);
    return this.view(tender, user);
  }

  publish(user: User, id: string) {
    const tender = this.find(id, user);
    if (tender.published) return this.view(tender, user);
    if (closed(tender)) throw new ConflictException('Укажите новый срок приёма.');
    const updated = { ...tender, published: true };
    this.save(updated);
    return this.view(updated, user);
  }

  advance(user: User, id: string) {
    const tender = this.find(id, user);
    if (!demo || !tender.published) throw new ForbiddenException('Деморежим недоступен.');
    const updated = { ...tender, demoDeadlinePassed: true };
    this.save(updated);
    return this.view(updated, user);
  }

  offer(user: User, id: string, input: Input) {
    const tender = this.find(id, user);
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
    this.save(updated);
    return this.view(updated, user);
  }

  award(user: User, id: string, input: Input) {
    const tender = this.find(id, user);
    if (!tender.published || !closed(tender) || tender.decision) throw new ConflictException('Выбор победителя недоступен.');
    const supplier = text(input, 'supplier', 50);
    if (!tender.offers.some(offer => offer.supplier === supplier)) throw new BadRequestException('Выберите предложение.');
    const updated = { ...tender, decision: { supplier, reason: text(input, 'reason', 1000) } };
    this.save(updated);
    return this.view(updated, user);
  }
}

@Controller('api')
@UseGuards(SessionGuard)
class TenderController {
  constructor(private readonly tenders: TenderService) {}

  @Get('tenders')
  list(@CurrentUser() user: User) {
    return this.tenders.list(user);
  }

  @Get('tenders/:id')
  detail(@CurrentUser() user: User, @Param('id') id: string) {
    return this.tenders.detail(user, id);
  }

  @Post('tenders')
  @RequireRole('buyer')
  create(@CurrentUser() user: User, @Body() input: Input) {
    return this.tenders.create(user, input);
  }

  @Post('tenders/:id/edit')
  @RequireRole('buyer')
  edit(@CurrentUser() user: User, @Param('id') id: string, @Body() input: Input) {
    return this.tenders.edit(user, id, input);
  }

  @Post('tenders/:id/publish')
  @RequireRole('buyer')
  publish(@CurrentUser() user: User, @Param('id') id: string) {
    return this.tenders.publish(user, id);
  }

  @Post('tenders/:id/advance')
  @RequireRole('buyer')
  advance(@CurrentUser() user: User, @Param('id') id: string) {
    return this.tenders.advance(user, id);
  }

  @Post('tenders/:id/offers')
  @RequireRole('supplier')
  offer(@CurrentUser() user: User, @Param('id') id: string, @Body() input: Input) {
    return this.tenders.offer(user, id, input);
  }

  @Post('tenders/:id/award')
  @RequireRole('buyer')
  award(@CurrentUser() user: User, @Param('id') id: string, @Body() input: Input) {
    return this.tenders.award(user, id, input);
  }
}

@Module({ imports: [AuthModule], controllers: [TenderController], providers: [TenderService] })
export class TenderModule {}
