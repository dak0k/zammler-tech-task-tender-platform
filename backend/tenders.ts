import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Injectable, Module, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { TenderBase, TenderView, User } from '../contracts';
import { AuthModule, AuthService, CurrentUser, RequireRole, SessionGuard } from './auth';
import { Storage, StorageModule } from './storage';

type Offer = { supplier: string; price: number; days: number; comment: string; withdrawn?: boolean };
type Tender = {
  id: string; owner?: string; title: string; description: string; quantity: string; conditions: string;
  deadline: number; published: boolean; demoDeadlinePassed: boolean; offers: Offer[];
  decision?: { supplier: string; reason: string };
  criteria?: string;
  cancellationReason?: string;
  history?: { action: string; time: number }[];
};
type Input = Record<string, unknown>;
const file = process.env.TENDER_DATA_FILE ?? 'tenders.local.json';
const demo = process.env.TENDER_DEMO === '1';
const closed = (tender: Tender) => Boolean(tender.cancellationReason) || tender.demoDeadlinePassed || Date.now() >= tender.deadline;

function text(input: Input, key: string, max: number, optional = false): string {
  const raw = input?.[key];
  const value = typeof raw === 'string' ? raw.trim() : '';
  if ((!optional && !value) || value.length > max) throw new BadRequestException('Проверьте заполнение полей.');
  return value;
}

class TenderOperations {
  constructor(
    public tenders: Tender[],
    private readonly displayName: (id: string) => string,
  ) {}

  private save(tender: Tender, action: string) {
    tender.history = [...(tender.history ?? []), { action, time: Date.now() }];
    this.tenders = [...this.tenders.filter(item => item.id !== tender.id), tender];
  }

  private find(id: string, user: User) {
    const tender = this.tenders.find(item => item.id === id &&
      (user.role === 'buyer' ? (item.owner ?? 'buyer') === user.id : item.published));
    if (!tender) throw new NotFoundException('Тендер не найден.');
    return tender;
  }

  private view(tender: Tender, user: User): TenderView {
    const { id, title, description, quantity, conditions, deadline, published, decision, cancellationReason } = tender;
    const ended = closed(tender);
    const activeOffers = tender.offers.filter(offer => !offer.withdrawn);
    const status = !published ? 'Черновик' : cancellationReason ? 'Отменён' : decision ? 'Завершён' :
      !ended ? 'Приём предложений' : activeOffers.length ? 'Рассмотрение' : 'Не состоялся';
    const common: TenderBase = { id, title, description, quantity, conditions, criteria: tender.criteria ?? '',
      deadline, status, published, ended, cancellationReason };
    if (user.role === 'buyer') {
      return {
        ...common, audience: 'buyer', count: activeOffers.length, demo,
        offers: published && ended && !cancellationReason
          ? activeOffers.map(({ supplier, price, days, comment }) =>
            ({ supplier, price, days, comment, name: this.displayName(supplier) })) : undefined,
        history: (tender.history ?? []).filter(event =>
          (ended && !cancellationReason) || !event.action.startsWith('Предложение')),
        decision: decision && { name: this.displayName(decision.supplier), reason: decision.reason },
      };
    }
    const offer = tender.offers.find(item => item.supplier === user.id);
    return { ...common, audience: 'supplier', offer: offer && { price: offer.price, days: offer.days, comment: offer.comment,
      status: offer.withdrawn ? 'Отозвано' : cancellationReason ? 'Тендер отменён' :
        decision ? (decision.supplier === user.id ? 'Победило' : 'Не выбрано') : 'Подано' } };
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
      conditions: text(input, 'conditions', 2000), criteria: text(input, 'criteria', 1000),
      deadline, published: false, demoDeadlinePassed: false, offers: [], history: existing?.history,
    };
    this.save(tender, existing ? 'Черновик отредактирован' : 'Черновик создан');
    return this.view(tender, user);
  }

  publish(user: User, id: string) {
    const tender = this.find(id, user);
    if (tender.published) return this.view(tender, user);
    if (closed(tender)) throw new ConflictException('Укажите новый срок приёма.');
    const updated = { ...tender, published: true };
    this.save(updated, 'Тендер опубликован');
    return this.view(updated, user);
  }

  advance(user: User, id: string) {
    const tender = this.find(id, user);
    if (!demo || !tender.published) throw new ForbiddenException('Деморежим недоступен.');
    if (closed(tender)) return this.view(tender, user);
    const updated = { ...tender, demoDeadlinePassed: true };
    this.save(updated, 'Приём закрыт в деморежиме');
    return this.view(updated, user);
  }

  cancel(user: User, id: string, input: Input) {
    const tender = this.find(id, user);
    if (!tender.published || tender.decision || closed(tender)) {
      throw new ConflictException('Отменить тендер можно только во время приёма предложений.');
    }
    const updated = { ...tender, cancellationReason: text(input, 'reason', 1000) };
    this.save(updated, 'Тендер отменён');
    return this.view(updated, user);
  }

  offer(user: User, id: string, input: Input, editing = false) {
    const tender = this.find(id, user);
    const active = tender.offers.some(offer => offer.supplier === user.id && !offer.withdrawn);
    if (closed(tender) || editing !== active) {
      throw new ConflictException('Операция с предложением недоступна.');
    }
    const amount = text(input, 'price', 14);
    const price = Number(amount);
    const days = Number(text(input, 'days', 8));
    if (!/^\d+(\.\d{1,2})?$/.test(amount) || price <= 0 || !Number.isSafeInteger(days) || days <= 0) {
      throw new BadRequestException('Укажите положительную цену и срок поставки.');
    }
    const offer = { supplier: user.id, price, days, comment: text(input, 'comment', 1000, true) };
    const updated = { ...tender, offers: [...tender.offers.filter(item => item.supplier !== user.id), offer] };
    this.save(updated, editing ? 'Предложение обновлено' : 'Предложение подано');
    return this.view(updated, user);
  }

  withdraw(user: User, id: string) {
    const tender = this.find(id, user);
    if (closed(tender) || !tender.offers.some(offer => offer.supplier === user.id && !offer.withdrawn)) {
      throw new ConflictException('Отзыв предложения недоступен.');
    }
    const updated = { ...tender, offers: tender.offers.map(offer =>
      offer.supplier === user.id ? { ...offer, withdrawn: true } : offer) };
    this.save(updated, 'Предложение отозвано');
    return this.view(updated, user);
  }

  award(user: User, id: string, input: Input) {
    const tender = this.find(id, user);
    if (!tender.published || !closed(tender) || tender.decision || tender.cancellationReason) {
      throw new ConflictException('Выбор победителя недоступен.');
    }
    const supplier = text(input, 'supplier', 50);
    if (!tender.offers.some(offer => offer.supplier === supplier && !offer.withdrawn)) {
      throw new BadRequestException('Выберите действующее предложение.');
    }
    const updated = { ...tender, decision: { supplier, reason: text(input, 'reason', 1000) } };
    this.save(updated, 'Победитель выбран');
    return this.view(updated, user);
  }
}

@Injectable()
class TenderService {
  constructor(private readonly storage: Storage, private readonly auth: AuthService) {}

  async query<T>(read: (tenders: TenderOperations) => T) {
    const [tenders, names] = await Promise.all([this.storage.read<Tender[]>('tenders', file, []), this.auth.names()]);
    return read(new TenderOperations(tenders, id => names.get(id) ?? id));
  }

  async change<T>(operation: (tenders: TenderOperations) => T) {
    const names = await this.auth.names();
    return this.storage.update<Tender[], T>('tenders', file, [], current => {
      const tenders = new TenderOperations(current, id => names.get(id) ?? id);
      const result = operation(tenders);
      return { state: tenders.tenders, result };
    });
  }
}

@Controller('api')
@UseGuards(SessionGuard)
class TenderController {
  constructor(private readonly tenders: TenderService) {}

  @Get('tenders')
  list(@CurrentUser() user: User) {
    return this.tenders.query(tenders => tenders.list(user));
  }

  @Get('tenders/:id')
  detail(@CurrentUser() user: User, @Param('id') id: string) {
    return this.tenders.query(tenders => tenders.detail(user, id));
  }

  @Post('tenders')
  @RequireRole('buyer')
  create(@CurrentUser() user: User, @Body() input: Input) {
    return this.tenders.change(tenders => tenders.create(user, input));
  }

  @Post('tenders/:id/edit')
  @RequireRole('buyer')
  edit(@CurrentUser() user: User, @Param('id') id: string, @Body() input: Input) {
    return this.tenders.change(tenders => tenders.edit(user, id, input));
  }

  @Post('tenders/:id/publish')
  @RequireRole('buyer')
  publish(@CurrentUser() user: User, @Param('id') id: string) {
    return this.tenders.change(tenders => tenders.publish(user, id));
  }

  @Post('tenders/:id/advance')
  @RequireRole('buyer')
  advance(@CurrentUser() user: User, @Param('id') id: string) {
    return this.tenders.change(tenders => tenders.advance(user, id));
  }

  @Post('tenders/:id/offers')
  @RequireRole('supplier')
  offer(@CurrentUser() user: User, @Param('id') id: string, @Body() input: Input) {
    return this.tenders.change(tenders => tenders.offer(user, id, input));
  }

  @Post('tenders/:id/cancel')
  @RequireRole('buyer')
  cancel(@CurrentUser() user: User, @Param('id') id: string, @Body() input: Input) {
    return this.tenders.change(tenders => tenders.cancel(user, id, input));
  }

  @Post('tenders/:id/offers/edit')
  @RequireRole('supplier')
  editOffer(@CurrentUser() user: User, @Param('id') id: string, @Body() input: Input) {
    return this.tenders.change(tenders => tenders.offer(user, id, input, true));
  }

  @Post('tenders/:id/offers/withdraw')
  @RequireRole('supplier')
  withdraw(@CurrentUser() user: User, @Param('id') id: string) {
    return this.tenders.change(tenders => tenders.withdraw(user, id));
  }

  @Post('tenders/:id/award')
  @RequireRole('buyer')
  award(@CurrentUser() user: User, @Param('id') id: string, @Body() input: Input) {
    return this.tenders.change(tenders => tenders.award(user, id, input));
  }
}

@Module({ imports: [AuthModule, StorageModule], controllers: [TenderController], providers: [TenderService] })
export class TenderModule {}
