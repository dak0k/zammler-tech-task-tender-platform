import { useState, type FormEvent } from 'react';
import type { SupplierAccount, SupplierTender, TenderView, User } from '../contracts';

const money = new Intl.NumberFormat('ru-KZ', { style: 'currency', currency: 'KZT' });
const date = new Intl.DateTimeFormat('ru-KZ', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Almaty' });

type FormHandler = (event: FormEvent<HTMLFormElement>) => void;
export type FormValues = Record<string, FormDataEntryValue>;
export type TenderCommand = 'publish' | 'advance' | 'award' | 'cancel' | 'offers' | 'offers/edit' | 'offers/withdraw';

export function LoginForm({ busy, onSubmit }: { busy: boolean; onSubmit: FormHandler }) {
  return <section className="login"><h1>Вход в кабинет</h1>
      <form onSubmit={onSubmit}>
        <label>Логин<input name="login" autoComplete="username" required /></label>
        <label>Пароль<input name="password" type="password" autoComplete="current-password" required /></label>
        <button disabled={busy}>Войти</button>
      </form>
    </section>;
}

export function DraftForm({ current, busy, onSubmit, onCancel }: {
  current?: TenderView; busy: boolean; onSubmit: FormHandler; onCancel: () => void;
}) {
  return <><h1>{current ? 'Редактирование черновика' : 'Создать тендер'}</h1>
      <section><form onSubmit={onSubmit}>
        <label>Название<input name="title" required maxLength={140} defaultValue={current?.title} /></label>
        <label>Предмет закупки<textarea name="description" required maxLength={2000} defaultValue={current?.description} /></label>
        <label>Количество и единица измерения<input name="quantity" required maxLength={100} defaultValue={current?.quantity} /></label>
        <label>Требования к поставке<textarea name="conditions" required maxLength={2000} defaultValue={current?.conditions} /></label>
        <label>Критерии выбора<textarea name="criteria" required maxLength={1000} defaultValue={current?.criteria} /></label>
        <label>Окончание приёма (UTC+5)<input name="deadline" type="datetime-local" required
          defaultValue={current && new Date(current.deadline + 18_000_000).toISOString().slice(0, 16)} /></label>
        <div className="actions"><button disabled={busy}>Сохранить черновик</button>
          <button type="button" disabled={busy} className="secondary" onClick={onCancel}>Отмена</button></div>
      </form></section></>;
}

export function TenderList({ user, list, busy, onCreate, onOpen }: {
  user: User; list: TenderView[]; busy: boolean; onCreate: () => void; onOpen: (id: string) => void;
}) {
  const updates = list.filter((tender): tender is SupplierTender =>
    tender.audience === 'supplier' && Boolean(tender.offer) &&
    (tender.status === 'Отменён' || tender.status === 'Завершён' || tender.status === 'Не состоялся'));
  return <><h1>{user.role === 'buyer' ? 'Мои тендеры' : 'Тендеры поставщика'}</h1>
      {user.role === 'buyer' && <button disabled={busy} onClick={onCreate}>Создать тендер</button>}
      {user.role === 'supplier' && updates.length > 0 && <section aria-live="polite">
        <h2>Уведомления</h2>
        <ul>{updates.map(tender => <li key={tender.id}>
          {tender.title} — {tender.cancellationReason ? 'тендер отменён' :
            tender.status === 'Не состоялся' ? 'тендер не состоялся' : tender.offer?.status}
        </li>)}</ul>
      </section>}
      {list.length ? list.map(tender => <section key={tender.id}>
        <span>{tender.audience === 'supplier' ? tender.offer?.status ?? tender.status : tender.status}</span><h2>{tender.title}</h2>
        <p className="hint">Окончание приёма: {date.format(tender.deadline)} (UTC+5)</p>
        <button className="secondary" disabled={busy} onClick={() => onOpen(tender.id)}>Открыть тендер</button>
      </section>) : <p>Тендеров пока нет.</p>}</>;
}

export function SupplierAccounts({ accounts, busy, onBack, onCreate, onAccess }: {
  accounts: SupplierAccount[]; busy: boolean; onBack: () => void; onCreate: FormHandler;
  onAccess: (id: string, enabled: boolean) => void;
}) {
  return <><h1>Учётные записи поставщиков</h1>
    <button className="secondary" disabled={busy} onClick={onBack}>К списку тендеров</button>
    <section><h2>Поставщики</h2>
      <div className="scroll" tabIndex={0} aria-label="Таблица поставщиков"><table>
        <thead><tr><th>Поставщик</th><th>Логин</th><th>Доступ</th><th>Действие</th></tr></thead>
        <tbody>{accounts.map(account => <tr key={account.id}>
          <th scope="row">{account.name}</th><td>{account.id}</td><td>{account.disabled ? 'Отключён' : 'Активен'}</td>
          <td><button className="secondary" disabled={busy} onClick={() => onAccess(account.id, account.disabled)}>
            {account.disabled ? 'Включить доступ' : 'Отключить доступ'}
          </button></td>
        </tr>)}</tbody>
      </table></div>
    </section>
    <section><h2>Добавить поставщика</h2><form onSubmit={onCreate}>
      <label>Название компании<input name="name" required maxLength={140} /></label>
      <label>Логин<input name="login" required minLength={3} maxLength={40} autoComplete="off" /></label>
      <label>Пароль от 12 символов<input name="password" type="password" required minLength={12} maxLength={256} autoComplete="new-password" /></label>
      <button disabled={busy}>Создать аккаунт</button>
    </form></section>
  </>;
}

function OfferForm({ offer, busy, onSubmit, label }: {
  offer?: SupplierTender['offer']; busy: boolean; onSubmit: FormHandler; label: string;
}) {
  return <form onSubmit={onSubmit}>
    <label>Общая цена с доставкой, ₸<input name="price" type="number" min="0.01" step="0.01" required defaultValue={offer?.price} /></label>
    <label>Срок поставки, календарных дней<input name="days" type="number" min="1" step="1" required defaultValue={offer?.days} /></label>
    <label>Комментарий (необязательно)<textarea name="comment" maxLength={1000} defaultValue={offer?.comment} /></label>
    <button disabled={busy}>{label}</button>
  </form>;
}

export function TenderDetail({ tender, busy, onBack, onRefresh, onEdit, onCommand }: {
  tender: TenderView;
  busy: boolean;
  onBack: () => void;
  onRefresh: () => void;
  onEdit: () => void;
  onCommand: (command: TenderCommand, input?: FormValues) => Promise<boolean>;
}) {
  const [mode, setMode] = useState<'edit' | 'withdraw' | 'cancel'>();

  function submitCommand(event: FormEvent<HTMLFormElement>, command: TenderCommand) {
    event.preventDefault();
    void execute(command, Object.fromEntries(new FormData(event.currentTarget)));
  }

  async function execute(command: TenderCommand, input?: FormValues) {
    if (await onCommand(command, input)) setMode(undefined);
  }

  return <>
      <div className="actions"><button className="secondary" disabled={busy} onClick={onBack}>К списку тендеров</button>
        <button className="secondary" disabled={busy} onClick={onRefresh}>Обновить</button></div>
      <section className="summary"><span>{tender.status}</span><h1>{tender.title}</h1>
        <p>{tender.description}</p><p><strong>Объём:</strong> {tender.quantity}</p>
        <p><strong>Требования:</strong> {tender.conditions}</p>
        {tender.criteria && <p><strong>Критерии выбора:</strong> {tender.criteria}</p>}
        <p><strong>Окончание приёма:</strong> {date.format(tender.deadline)} (UTC+5)</p>
        {tender.cancellationReason && <p><strong>Причина отмены:</strong> {tender.cancellationReason}</p>}
      </section>
      {tender.audience === 'buyer' ? <section>
        {tender.cancellationReason ? <p>Приём предложений закрыт. Победитель не выбирается.</p> :
        !tender.published ? <div className="actions">
          <button className="secondary" disabled={busy} onClick={onEdit}>Редактировать черновик</button>
          <button disabled={busy} onClick={() => onCommand("publish")}>Опубликовать тендер</button>
        </div> : !tender.ended ? <>
          <h2>Подано предложений: {tender.count}</h2>
          <p>Цены, сроки и комментарии откроются после дедлайна.</p>
          <div className="actions">
            {tender.demo && <button disabled={busy} onClick={() => onCommand("advance")}>Перейти за дедлайн (демо)</button>}
            {mode !== 'cancel' && <button className="secondary" disabled={busy} onClick={() => setMode('cancel')}>Отменить тендер</button>}
          </div>
          {mode === 'cancel' && <form onSubmit={event => submitCommand(event, 'cancel')}>
            <label>Причина отмены<textarea name="reason" required maxLength={1000} /></label>
            <div className="actions"><button disabled={busy}>Подтвердить отмену</button>
              <button type="button" className="secondary" disabled={busy} onClick={() => setMode(undefined)}>Назад</button></div>
          </form>}
        </> : !tender.offers?.length ? <p>К окончанию приёма предложений не поступило.</p> :
          <><h2>Сравнение предложений</h2>
            <form onSubmit={event => submitCommand(event, 'award')}>
              <div className="scroll" tabIndex={0} aria-label="Таблица предложений"><table>
                <thead><tr><th>Поставщик</th><th>Общая цена</th><th>Срок, дней</th><th>Комментарий</th>
                  {!tender.decision && <th>Выбор</th>}</tr></thead>
                <tbody>{tender.offers.map(offer => <tr key={offer.supplier}>
                  <th scope="row">{offer.name}</th><td>{money.format(offer.price)}</td><td>{offer.days}</td>
                  <td>{offer.comment || '—'}</td>{!tender.decision && <td>
                    <input type="radio" name="supplier" value={offer.supplier} aria-label={'Выбрать ' + offer.name} required />
                  </td>}</tr>)}</tbody>
              </table></div>
              {tender.decision ? <><p><strong>Победитель — {tender.decision.name}</strong></p><p>{tender.decision.reason}</p></> :
                <><label>Обоснование выбора<textarea name="reason" required maxLength={1000} /></label>
                  <button disabled={busy}>Подтвердить победителя</button></>}
            </form></>}
        {tender.history.length > 0 && <details><summary>История тендера</summary><ol>
          {tender.history.map((event, index) => <li key={index}>{date.format(event.time)} — {event.action}</li>)}
        </ol></details>}
      </section> : <section>
        {tender.offer && <><h2>Моё предложение · {tender.offer.status}</h2>
          <p>{money.format(tender.offer.price)} · {tender.offer.days} календ. дн.</p>
          {tender.offer.comment && <p>{tender.offer.comment}</p>}</>}
        {tender.ended ? (!tender.offer && <p>Приём предложений завершён.</p>) :
          tender.offer?.status !== 'Подано' ? <>
            <h2>Подать предложение</h2>
            <OfferForm busy={busy} label="Подать предложение" onSubmit={event => submitCommand(event, 'offers')} />
          </> : mode === 'edit' ? <>
            <OfferForm offer={tender.offer} busy={busy} label="Сохранить изменения"
              onSubmit={event => submitCommand(event, 'offers/edit')} />
            <button className="secondary" disabled={busy} onClick={() => setMode(undefined)}>Назад</button>
          </> : <div className="actions">
            <button className="secondary" disabled={busy} onClick={() => setMode('edit')}>Редактировать предложение</button>
            {mode === 'withdraw' ?
              <><button disabled={busy} onClick={() => void execute('offers/withdraw')}>Подтвердить отзыв</button>
                <button className="secondary" disabled={busy} onClick={() => setMode(undefined)}>Назад</button></> :
              <button className="secondary" disabled={busy} onClick={() => setMode('withdraw')}>Отозвать предложение</button>}
          </div>}
      </section>}
    </>;
}
