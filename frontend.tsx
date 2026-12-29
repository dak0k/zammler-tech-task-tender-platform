import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

type User = { id: string; name: string; role: 'buyer' | 'supplier' };
type Offer = { price: number; days: number; comment: string };
type Tender = {
  id: string; title: string; description: string; quantity: string; conditions: string;
  deadline: number; status: string; published: boolean; ended: boolean; demo?: boolean; count?: number;
  offer?: Offer & { status: string };
  offers?: (Offer & { supplier: string; name: string })[];
  decision?: { name: string; reason: string };
};

class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function api<T>(path: string, input?: Record<string, FormDataEntryValue>): Promise<T> {
  const response = await fetch('/api/' + path, input && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  const result = await response.json();
  if (!response.ok) throw new ApiError(response.status, result.message);
  return result;
}

const money = new Intl.NumberFormat('ru-KZ', { style: 'currency', currency: 'KZT' });
const date = new Intl.DateTimeFormat('ru-KZ', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Almaty' });

function App() {
  const [user, setUser] = useState<User | null>();
  const [list, setList] = useState<Tender[]>([]);
  const [current, setCurrent] = useState<Tender>();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(action: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        setUser(null);
        setCurrent(undefined);
        setEditing(false);
      }
      setError(failure instanceof Error ? failure.message : 'Не удалось выполнить действие.');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void (async () => {
      try {
        const account = await api<User>('me');
        setList(await api<Tender[]>('tenders'));
        setUser(account);
      } catch (failure) {
        if (!(failure instanceof ApiError && failure.status === 401)) setError('Не удалось загрузить кабинет.');
        setUser(null);
      }
    })();
  }, []);

  function submit(action: (values: Record<string, FormDataEntryValue>) => Promise<void>) {
    return (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(event.currentTarget));
      void run(() => action(values));
    };
  }

  function command(action: string, input: Record<string, FormDataEntryValue> = {}) {
    return async () => setCurrent(await api<Tender>('tenders/' + current?.id + '/' + action, input));
  }

  function action(label: string, handler: () => Promise<void>, secondary = false) {
    return <button type="button" disabled={busy} className={secondary ? 'secondary' : undefined}
      onClick={() => void run(handler)}>{label}</button>;
  }

  const alert = error && <p className="error" role="alert">{error}</p>;
  let content: ReactNode;
  if (user === undefined) {
    content = <p>Загрузка кабинета…</p>;
  } else if (!user) {
    content = <section className="login"><h1>Вход в кабинет</h1>{alert}
      <form onSubmit={submit(async input => {
        const account = await api<User>('login', input);
        setList(await api<Tender[]>('tenders'));
        setUser(account);
      })}>
        <label>Логин<input name="login" autoComplete="username" required /></label>
        <label>Пароль<input name="password" type="password" autoComplete="current-password" required /></label>
        <button disabled={busy}>Войти</button>
      </form>
    </section>;
  } else if (editing) {
    content = <><h1>{current ? 'Редактирование черновика' : 'Создать тендер'}</h1>{alert}
      <section><form onSubmit={submit(async input => {
        setCurrent(await api<Tender>(current ? 'tenders/' + current.id + '/edit' : 'tenders', input));
        setEditing(false);
      })}>
        <label>Название<input name="title" required maxLength={140} defaultValue={current?.title} /></label>
        <label>Предмет закупки<textarea name="description" required maxLength={2000} defaultValue={current?.description} /></label>
        <label>Количество и единица измерения<input name="quantity" required maxLength={100} defaultValue={current?.quantity} /></label>
        <label>Требования к поставке<textarea name="conditions" required maxLength={2000} defaultValue={current?.conditions} /></label>
        <label>Окончание приёма (UTC+5)<input name="deadline" type="datetime-local" required
          defaultValue={current && new Date(current.deadline + 18_000_000).toISOString().slice(0, 16)} /></label>
        <div className="actions"><button disabled={busy}>Сохранить черновик</button>
          {action('Отмена', async () => setEditing(false), true)}</div>
      </form></section></>;
  } else if (!current) {
    content = <><h1>{user.role === 'buyer' ? 'Мои тендеры' : 'Тендеры поставщика'}</h1>{alert}
      {user.role === 'buyer' && action('Создать тендер', async () => setEditing(true))}
      {list.length ? list.map(tender => <section key={tender.id}>
        <span>{tender.offer?.status ?? tender.status}</span><h2>{tender.title}</h2>
        <p className="hint">Окончание приёма: {date.format(tender.deadline)} (UTC+5)</p>
        {action('Открыть тендер', async () => setCurrent(await api<Tender>('tenders/' + tender.id)), true)}
      </section>) : <p>Тендеров пока нет.</p>}</>;
  } else {
    const tender = current;
    content = <>
      <div className="actions">{action('К списку тендеров', async () => {
        setList(await api<Tender[]>('tenders'));
        setCurrent(undefined);
      }, true)}
      {action('Обновить', async () => setCurrent(await api<Tender>('tenders/' + tender.id)), true)}</div>
      {alert}
      <section className="summary"><span>{tender.status}</span><h1>{tender.title}</h1>
        <p>{tender.description}</p><p><strong>Объём:</strong> {tender.quantity}</p>
        <p><strong>Требования:</strong> {tender.conditions}</p>
        <p><strong>Окончание приёма:</strong> {date.format(tender.deadline)} (UTC+5)</p>
      </section>
      {user.role === 'buyer' ? <section>
        {!tender.published ? <div className="actions">
          {action('Редактировать черновик', async () => setEditing(true), true)}
          {action('Опубликовать тендер', command('publish'))}
        </div> : !tender.ended ? <>
          <h2>Подано предложений: {tender.count}</h2>
          <p>Цены, сроки и комментарии откроются после дедлайна.</p>
          {tender.demo && action('Перейти за дедлайн (демо)', command('advance'))}
        </> : !tender.offers?.length ? <p>К окончанию приёма предложений не поступило.</p> :
          <><h2>Сравнение предложений</h2>
            <form onSubmit={submit(values => command('award', values)())}>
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
            <><h2>Подать предложение</h2><form onSubmit={submit(values => command('offers', values)())}>
              <label>Общая цена с доставкой, ₸<input name="price" type="number" min="0.01" step="0.01" required /></label>
              <label>Срок поставки, календарных дней<input name="days" type="number" min="1" step="1" required /></label>
              <label>Комментарий (необязательно)<textarea name="comment" maxLength={1000} /></label>
              <button disabled={busy}>Подать предложение</button>
            </form></>}
      </section>}
    </>;
  }
  return <><header><div><strong>Закупки</strong>{user && <><span>{user.name}</span>
    {action('Выйти', async () => {
      await api('logout', {});
      setUser(null);
      setList([]);
      setCurrent(undefined);
      setEditing(false);
    }, true)}</>}</div></header><main aria-busy={busy}>{content}</main></>;
}

createRoot(document.getElementById('root')!).render(<App />);
