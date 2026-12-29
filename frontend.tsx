import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { SupplierAccount, TenderView, User } from './contracts';
import { api, ApiError } from './frontend/api';
import { DraftForm, LoginForm, SupplierAccounts, TenderDetail, TenderList } from './frontend/screens';

function App() {
  const [user, setUser] = useState<User | null>();
  const [list, setList] = useState<TenderView[]>([]);
  const [current, setCurrent] = useState<TenderView>();
  const [editing, setEditing] = useState(false);
  const [accounts, setAccounts] = useState<SupplierAccount[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(action: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await action();
      return true;
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        setUser(null);
        setCurrent(undefined);
        setEditing(false);
        setAccounts(undefined);
      }
      setError(failure instanceof Error ? failure.message : 'Не удалось выполнить действие.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void (async () => {
      try {
        const account = await api<User>('me');
        setList(await api<TenderView[]>('tenders'));
        setUser(account);
      } catch (failure) {
        if (!(failure instanceof ApiError && failure.status === 401)) setError('Не удалось загрузить кабинет.');
        setUser(null);
      }
    })();
  }, []);

  useEffect(() => {
    if (user?.role !== 'supplier' || current) return;
    let active = true;
    async function refresh() {
      try {
        const tenders = await api<TenderView[]>('tenders');
        if (active) setList(tenders);
      } catch {
        // Interactive requests still report connection and session failures.
      }
    }
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [user, current]);

  function submit(action: (values: Record<string, FormDataEntryValue>) => Promise<void>) {
    return (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(event.currentTarget));
      void run(() => action(values));
    };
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
    content = <LoginForm busy={busy} onSubmit={submit(async input => {
      const account = await api<User>('login', input);
      setList(await api<TenderView[]>('tenders'));
      setUser(account);
    })} />;
  } else if (accounts) {
    content = <SupplierAccounts accounts={accounts} busy={busy} onBack={() => setAccounts(undefined)}
      onCreate={event => {
        const form = event.currentTarget;
        submit(async input => {
          setAccounts(await api<SupplierAccount[]>('suppliers', input));
          form.reset();
        })(event);
      }}
      onAccess={(id, enabled) => void run(async () => {
        setAccounts(await api<SupplierAccount[]>('suppliers/' + id + '/access', { enabled }));
      })} />;
  } else if (editing) {
    content = <DraftForm current={current} busy={busy} onCancel={() => setEditing(false)}
      onSubmit={submit(async input => {
        setCurrent(await api<TenderView>(current ? 'tenders/' + current.id + '/edit' : 'tenders', input));
        setEditing(false);
      })} />;
  } else if (!current) {
    content = <>{user.role === 'buyer' && action('Учётные записи поставщиков', async () => {
      setAccounts(await api<SupplierAccount[]>('suppliers'));
    }, true)}
      <TenderList user={user} list={list} busy={busy} onCreate={() => setEditing(true)}
        onOpen={id => void run(async () => setCurrent(await api<TenderView>('tenders/' + id)))} /></>;
  } else {
    const path = 'tenders/' + current.id;
    content = <TenderDetail tender={current} busy={busy} onEdit={() => setEditing(true)}
      onBack={() => void run(async () => {
        setList(await api<TenderView[]>('tenders'));
        setCurrent(undefined);
      })}
      onRefresh={() => void run(async () => setCurrent(await api<TenderView>(path)))}
      onCommand={(command, input = {}) => run(async () => {
        setCurrent(await api<TenderView>(path + '/' + command, input));
      })} />;
  }
  return <><header><div><strong>Закупки</strong>{user && <><span>{user.name}</span>
    {action('Выйти', async () => {
      await api('logout', {});
      setUser(null);
      setList([]);
      setCurrent(undefined);
      setEditing(false);
      setAccounts(undefined);
    }, true)}</>}</div></header><main aria-busy={busy}>{alert}{content}</main></>;
}

createRoot(document.getElementById('root')!).render(<App />);
