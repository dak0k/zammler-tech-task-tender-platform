import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

test('PostgreSQL сохраняет правки заявок и результат между запусками', { timeout: 45_000 }, async () => {
  const db = await PGlite.create();
  const socket = new PGLiteSocketServer({ db, port: 0, maxConnections: 8 });
  await socket.start();
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const address = listener.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>(resolve => listener.close(() => resolve()));

  const origin = 'http://127.0.0.1:' + port;
  let server: ReturnType<typeof spawn> | undefined;

  async function start() {
    const processHandle = spawn(process.execPath, ['dist/server.js'], {
      env: {
        ...process.env, TENDER_PORT: String(port), TENDER_DEMO: '1',
        TENDER_BUYER_PASSWORD: 'Buyer-demo-2027', TENDER_ALMA_PASSWORD: 'Alma-demo-2027',
        TENDER_OFFICE_PASSWORD: 'Office-demo-2027',
        DATABASE_URL: 'postgresql://postgres@' + socket.getServerConn() + '/postgres?sslmode=disable',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    server = processHandle;
    await Promise.race([
      (async () => {
        for await (const chunk of processHandle.stdout!) {
          if (String(chunk).includes('successfully started')) return;
        }
        throw new Error('Сервер завершился до запуска');
      })(),
      once(processHandle, 'exit').then(() => { throw new Error('Сервер завершился до запуска'); }),
    ]);
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        if ((await fetch(origin + '/api/me', { headers: { Connection: 'close' } })).status === 401) return;
      } catch {
        // Nest can finish initializing routes before the HTTP listener accepts connections.
      }
      await delay(100);
    }
    throw new Error('HTTP-сервер не отвечает после запуска');
  }

  async function stop() {
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit');
      server.kill();
      await exited;
    }
  }

  async function request(path: string, cookie?: string, body?: unknown) {
    const headers = new Headers({ Connection: 'close' });
    if (cookie) headers.set('Cookie', cookie);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    return fetch(origin + '/api/' + path, {
      headers, method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function login(login: string, password: string) {
    const response = await request('login', undefined, { login, password });
    assert.equal(response.status, 201);
    return response.headers.get('set-cookie')!.split(';')[0];
  }

  try {
    await start();
    const registration = { login: 'registration-test', password: 'Registration-2027', name: 'Тестовый поставщик', role: 'buyer' };
    assert.equal((await request('register', undefined, registration)).status, 201);
    assert.equal((await request('register', undefined, registration)).status, 409);
    const registered = await login(registration.login, registration.password);
    assert.equal((await (await request('me', registered)).json()).role, 'supplier');
    assert.equal((await request('tenders', registered, {})).status, 403);
    const buyer = await login('buyer', 'Buyer-demo-2027');
    const created = await request('tenders', buyer, {
      title: 'Поставка бумаги', description: 'Бумага A4', quantity: '100 упаковок',
      conditions: 'Доставка в Алматы', criteria: 'Цена и срок',
      deadline: new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 16),
    });
    assert.equal(created.status, 201);
    const path = 'tenders/' + (await created.json()).id;
    assert.equal((await request(path + '/publish', buyer, {})).status, 201);
    const alma = await login('alma', 'Alma-demo-2027');
    const office = await login('office', 'Office-demo-2027');
    const responses = await Promise.all([
      request(path + '/offers', alma, { price: '235000', days: '2' }),
      request(path + '/offers', office, { price: '220000', days: '7' }),
    ]);
    assert.deepEqual(responses.map(response => response.status), [201, 201]);
    assert.equal((await request(path + '/offers/edit', alma, { price: '230000', days: '2' })).status, 201);
    assert.equal((await request(path + '/offers/withdraw', office, {})).status, 201);
    assert.equal((await request(path + '/advance', buyer, {})).status, 201);
    const comparison = await (await request(path, buyer)).json();
    assert.equal(comparison.offers.length, 1);
    assert.equal(comparison.offers[0].price, 230000);
    assert.equal((await request(path + '/award', buyer, { supplier: 'alma', reason: 'Срок поставки' })).status, 201);
    await stop();
    await start();
    await login(registration.login, registration.password);
    const next = await login('alma', 'Alma-demo-2027');
    const result = await (await request(path, next)).json();
    assert.equal(result.offer.status, 'Победило');
    assert.equal(result.offer.price, 230000);
  } finally {
    await stop();
    await socket.stop();
    await db.close();
  }
});
