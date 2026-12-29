import type { FormEvent } from 'react';
import type { TenderView, User } from '../contracts';

const money = new Intl.NumberFormat('ru-KZ', { style: 'currency', currency: 'KZT' });
const date = new Intl.DateTimeFormat('ru-KZ', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Almaty' });

type FormHandler = (event: FormEvent<HTMLFormElement>) => void;
export type FormValues = Record<string, FormDataEntryValue>;
export type TenderCommand = 'publish' | 'advance' | 'award' | 'offers';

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
        <label>Окончание приёма (UTC+5)<input name="deadline" type="datetime-local" required
          defaultValue={current && new Date(current.deadline + 18_000_000).toISOString().slice(0, 16)} /></label>
        <div className="actions"><button disabled={busy}>Сохранить черновик</button>
          <button type="button" disabled={busy} className="secondary" onClick={onCancel}>Отмена</button></div>
      </form></section></>;
}

export function TenderList({ user, list, busy, onCreate, onOpen }: {
  user: User; list: TenderView[]; busy: boolean; onCreate: () => void; onOpen: (id: string) => void;
}) {
  return <><h1>{user.role === 'buyer' ? 'Мои тендеры' : 'Тендеры поставщика'}</h1>
      {user.role === 'buyer' && <button disabled={busy} onClick={onCreate}>Создать тендер</button>}
      {list.length ? list.map(tender => <section key={tender.id}>
        <span>{tender.audience === 'supplier' ? tender.offer?.status ?? tender.status : tender.status}</span><h2>{tender.title}</h2>
        <p className="hint">Окончание приёма: {date.format(tender.deadline)} (UTC+5)</p>
        <button className="secondary" disabled={busy} onClick={() => onOpen(tender.id)}>Открыть тендер</button>
      </section>) : <p>Тендеров пока нет.</p>}</>;
}

export function TenderDetail({ tender, busy, onBack, onRefresh, onEdit, onCommand }: {
  tender: TenderView;
  busy: boolean;
  onBack: () => void;
  onRefresh: () => void;
  onEdit: () => void;
  onCommand: (command: TenderCommand, input?: FormValues) => void;
}) {
  function submitCommand(event: FormEvent<HTMLFormElement>, command: TenderCommand) {
    event.preventDefault();
    onCommand(command, Object.fromEntries(new FormData(event.currentTarget)));
  }

  return <>
      <div className="actions"><button className="secondary" disabled={busy} onClick={onBack}>К списку тендеров</button>
        <button className="secondary" disabled={busy} onClick={onRefresh}>Обновить</button></div>
      <section className="summary"><span>{tender.status}</span><h1>{tender.title}</h1>
        <p>{tender.description}</p><p><strong>Объём:</strong> {tender.quantity}</p>
        <p><strong>Требования:</strong> {tender.conditions}</p>
        <p><strong>Окончание приёма:</strong> {date.format(tender.deadline)} (UTC+5)</p>
      </section>
      {tender.audience === 'buyer' ? <section>
        {!tender.published ? <div className="actions">
          <button className="secondary" disabled={busy} onClick={onEdit}>Редактировать черновик</button>
          <button disabled={busy} onClick={() => onCommand("publish")}>Опубликовать тендер</button>
        </div> : !tender.ended ? <>
          <h2>Подано предложений: {tender.count}</h2>
          <p>Цены, сроки и комментарии откроются после дедлайна.</p>
          {tender.demo && <button disabled={busy} onClick={() => onCommand("advance")}>Перейти за дедлайн (демо)</button>}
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
      </section> : <section>
        {tender.offer ? <><h2>Моё предложение · {tender.offer.status}</h2>
          <p>{money.format(tender.offer.price)} · {tender.offer.days} календ. дн.</p>
          {tender.offer.comment && <p>{tender.offer.comment}</p>}</> :
          tender.ended ? <p>Приём предложений завершён.</p> :
            <><h2>Подать предложение</h2><form onSubmit={event => submitCommand(event, 'offers')}>
              <label>Общая цена с доставкой, ₸<input name="price" type="number" min="0.01" step="0.01" required /></label>
              <label>Срок поставки, календарных дней<input name="days" type="number" min="1" step="1" required /></label>
              <label>Комментарий (необязательно)<textarea name="comment" maxLength={1000} /></label>
              <button disabled={busy}>Подать предложение</button>
            </form></>}
      </section>}
    </>;
}
