// 월말결산서 내역 줄: 통장마다 정한 줄, 거래 입력 때 고르기, 마감 후에도 줄만 고치기, 개시 전 누계, 짐작 규칙, 백업·복구
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, d1Adapter, worker } from './helpers.js';
import { guessItem, itemFor } from '../public/js/shared/items.js';

function setup(db = createDb()) {
  const env = { DB: d1Adapter(db), AUTH_MODE: 'dev', DEV_USER: 'office@test' };
  const api = async (method, path, body) => {
    const res = await worker.fetch(new Request(`http://local${path}`, {
      method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    }), env);
    return { status: res.status, body: await res.json() };
  };
  return { db, api };
}

async function base(api) {
  const s = (await api('GET', '/api/settings')).body;
  const special = s.accounts.filter((a) => a.fundCode === 'SPECIAL' && a.isActive);
  return { date: s.parish.startDate, acc: special[0], other: special[1] };
}

const itemsOf = async (api, accountId) => (await api('GET', '/api/settings')).body.accounts.find((a) => a.id === accountId);

test('내역 줄: 정하고 이름 · 순서 바꾸기, 같은 이름 · 따로 있는 줄 이름은 거부, 다른 통장 줄은 못 고름', async () => {
  const { api } = setup();
  const b = await base(api);
  const put = (items, carryIn) => api('PUT', `/api/accounts/${b.acc.id}/items`, { carryIn, items });
  let r = await put([
    { direction: 'IN', name: '발전기금' }, { direction: 'IN', name: '수입이자' }, { direction: 'IN', name: '기타' },
    { direction: 'OUT', name: '관리 운영비' }, { direction: 'OUT', name: '기타' },
  ]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let a = await itemsOf(api, b.acc.id);
  assert.deepEqual(a.items.map((i) => `${i.direction}:${i.name}`), ['IN:발전기금', 'IN:수입이자', 'IN:기타', 'OUT:관리 운영비', 'OUT:기타']);
  assert.equal(a.carryIn, null);

  // 거래가 고른 줄은 이름을 바꿔도 그대로
  const dev = a.items[0];
  const tx = await api('POST', '/api/transactions', { date: b.date, direction: 'IN', accountId: b.acc.id, amount: 1000, payer: '홍길동', memo: '약정', itemId: dev.id });
  assert.equal(tx.status, 201, JSON.stringify(tx.body));
  r = await put([{ id: dev.id, direction: 'IN', name: '본당발전기금' }, ...a.items.slice(1).map(({ id, direction, name }) => ({ id, direction, name }))], '5,000');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  a = await itemsOf(api, b.acc.id);
  assert.equal(a.items[0].name, '본당발전기금');
  assert.equal(a.items[0].txCount, 1);
  assert.equal(a.carryIn, 5000);
  const t = (await api('GET', `/api/day?date=${b.date}`)).body.transactions.find((x) => x.id === tx.body.id);
  assert.equal(t.itemId, dev.id);

  assert.equal((await put([{ direction: 'IN', name: '기타' }, { direction: 'IN', name: '기 타' }])).status, 400);
  assert.equal((await put([{ direction: 'IN', name: '전년도 이월금' }])).status, 400);
  // 다른 통장의 줄 · 반대쪽(지출) 줄은 고를 수 없다
  const out = a.items.find((i) => i.direction === 'OUT');
  assert.equal((await api('POST', '/api/transactions', { date: b.date, direction: 'IN', accountId: b.acc.id, amount: 1, payer: 'x', itemId: out.id })).status, 400);
  assert.equal((await api('POST', '/api/transactions', { date: b.date, direction: 'OUT', accountId: b.other.id, amount: 1, itemId: out.id })).status, 400);

  // 줄을 지우면 그 줄을 고른 거래는 고르지 않은 것으로 (짐작)
  r = await put(a.items.slice(1).map(({ id, direction, name }) => ({ id, direction, name })));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await api('GET', `/api/day?date=${b.date}`)).body.transactions.find((x) => x.id === tx.body.id).itemId, null);
});

test('마감한 날도 내역 줄만 고칠 수 있고, 수정하면 새로 고른 줄, 이체 수정은 통장이 같으면 줄 유지', async () => {
  const { api } = setup();
  const b = await base(api);
  await api('PUT', `/api/accounts/${b.acc.id}/items`, { items: [
    { direction: 'IN', name: '후원회비' }, { direction: 'IN', name: '기타' }, { direction: 'OUT', name: '교구 납부' }, { direction: 'OUT', name: '기타' }] });
  const [fee, etc] = (await itemsOf(api, b.acc.id)).items;
  const r = await api('POST', '/api/transactions', { date: b.date, direction: 'IN', accountId: b.acc.id, amount: 3000, payer: '김', itemId: fee.id });
  // 수정: 다른 줄로
  assert.equal((await api('PUT', `/api/transactions/${r.body.id}`, { date: b.date, direction: 'IN', accountId: b.acc.id, amount: 3000, payer: '김', itemId: etc.id })).status, 200);
  const itemOf = async (id) => (await api('GET', `/api/day?date=${b.date}`)).body.transactions.find((x) => x.id === id).itemId;
  assert.equal(await itemOf(r.body.id), etc.id);

  // 이체 (다른 통장 → 이 통장): 받은 쪽 줄을 고르고, 금액만 고쳐도 줄은 그대로
  const x = await api('POST', '/api/transfers', { date: b.date, fromAccountId: b.other.id, toAccountId: b.acc.id, amount: 500 });
  const inId = x.body.ids[1];
  assert.equal((await api('PUT', `/api/transactions/${inId}/item`, { itemId: fee.id })).status, 200);
  assert.equal((await api('PUT', `/api/transactions/${inId}`, { date: b.date, fromAccountId: b.other.id, toAccountId: b.acc.id, amount: 700 })).status, 200);
  assert.equal(await itemOf(inId), fee.id);

  assert.equal((await api('POST', `/api/closings/${b.date}/close`, {})).status, 200);
  assert.equal((await api('PUT', `/api/transactions/${r.body.id}/item`, { itemId: fee.id })).status, 200);
  assert.equal(await itemOf(r.body.id), fee.id);
  assert.equal((await api('PUT', `/api/transactions/${r.body.id}/item`, { itemId: null })).status, 200);
  assert.equal(await itemOf(r.body.id), null);
  // 지출 줄은 수입 거래에 못 고름
  const out = (await itemsOf(api, b.acc.id)).items.find((i) => i.direction === 'OUT');
  assert.equal((await api('PUT', `/api/transactions/${r.body.id}/item`, { itemId: out.id })).status, 400);
});

test('결산서 자료에 내역 줄 · 개시 전 누계 · 전년도 이월금 · 고른 줄이 들어 있음, 백업 · 복구', async () => {
  const { api } = setup();
  const b = await base(api);
  await api('PUT', `/api/accounts/${b.acc.id}/items`, { carryIn: 100, items: [
    { direction: 'IN', name: '발전기금', openingAmount: '2,000' }, { direction: 'OUT', name: '재산세', openingAmount: 500 }] });
  const [dev] = (await itemsOf(api, b.acc.id)).items;
  const tx = await api('POST', '/api/transactions', { date: b.date, direction: 'IN', accountId: b.acc.id, amount: 1000, payer: '홍', itemId: dev.id });
  const y = b.date.slice(0, 4);
  const rep = (await api('GET', `/api/reports/accounts?from=${y}-01-01&to=${b.date}&doc=month`)).body;
  const a = rep.accounts.find((x) => x.id === b.acc.id);
  assert.equal(rep.startDate, b.date);
  assert.equal(a.carryIn, 100);
  assert.deepEqual(a.items.map((i) => [i.name, i.openingAmount]), [['발전기금', 2000], ['재산세', 500]]);
  assert.equal(a.rows.find((r) => r.id === tx.body.id).itemId, dev.id);

  const backup = (await api('GET', '/api/backup')).body;
  assert.equal(backup.tables.account_items.length, 2);
  assert.equal(backup.tables.tx_items.length, 1);
  assert.equal(backup.tables.accounts.find((x) => x.id === b.acc.id).carry_in, 100);

  const fresh = setup(createDb({ seed: false }));
  const res = await fresh.api('POST', '/api/restore', backup);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const a2 = await itemsOf(fresh.api, b.acc.id);
  assert.deepEqual(a2.items.map((i) => [i.name, i.openingAmount, i.txCount]), [['발전기금', 2000, 1], ['재산세', 500, 0]]);
  assert.equal(a2.carryIn, 100);
});

test('짐작: 같은 이름 · 이름을 품은 내용 · 이자 · 나머지는 첫 줄', () => {
  const items = [
    { id: 1, direction: 'IN', name: '발전기금' }, { id: 2, direction: 'IN', name: '재산조성비' },
    { id: 3, direction: 'IN', name: '수입이자' }, { id: 4, direction: 'IN', name: '기타' },
    { id: 5, direction: 'OUT', name: '관리 운영비' }, { id: 6, direction: 'OUT', name: '재산세' }, { id: 7, direction: 'OUT', name: '기타' },
  ];
  const g = (direction, memo) => guessItem(items, { direction, memo }).id;
  assert.equal(g('IN', '재산조성비'), 2);
  assert.equal(g('IN', '12월 재산조성비 이월'), 2);
  assert.equal(g('IN', '예금 이자'), 1); // 발전기금 통장: 수입은 재산조성비라고 적은 것 말고 모두 발전기금
  assert.equal(g('IN', '기타'), 1);
  assert.equal(g('IN', '약정 헌금'), 1);
  assert.equal(g('IN', ''), 1);
  assert.equal(g('OUT', '재산세 납부'), 6);
  assert.equal(g('OUT', '사제관 수리'), 5);
  assert.equal(g('OUT', '관리운영비'), 5); // 띄어쓰기 달라도
  // 고른 줄이 우선, 반대쪽 줄을 골라 두었으면 무시하고 짐작
  assert.equal(itemFor(items, { direction: 'IN', memo: '이자', itemId: 1 }).id, 1);
  assert.equal(itemFor(items, { direction: 'IN', memo: '이자', itemId: 6 }).id, 1);
  assert.equal(itemFor(items, { direction: 'IN', memo: '이자', itemId: 3 }).id, 3); // 직접 고른 수입이자는 그대로
  // 발전기금 줄이 없는 통장은 이자 → 이자 줄
  const plain = [{ id: 1, direction: 'IN', name: '헌금' }, { id: 3, direction: 'IN', name: '수입이자' }, { id: 4, direction: 'IN', name: '기타' }];
  assert.equal(guessItem(plain, { direction: 'IN', memo: '예금 이자' }).id, 3);
  assert.equal(guessItem(plain, { direction: 'IN', memo: '기타' }).id, 4);
});

test('본당발전기금 기본 줄: 수입은 모두 본당 발전기금, 재산조성비라고 적은 것만 재산조성비', async () => {
  const { itemsOf: linesOf } = await import('../public/js/shared/items.js');
  const items = linesOf({ name: '본당발전기금', items: [] });
  const g = (direction, memo) => guessItem(items, { direction, memo }).name;
  assert.equal(g('IN', '약정 헌금'), '본당발전기금');
  assert.equal(g('IN', '10월 발전기금'), '본당발전기금');
  assert.equal(g('IN', ''), '본당발전기금');
  assert.equal(g('IN', '12월 재산조성비'), '재산조성비');
  assert.equal(g('IN', '재산조성비'), '재산조성비');
  assert.equal(g('IN', '예금 이자'), '본당발전기금');
  assert.equal(g('OUT', '보일러 수리'), '관리비');
  assert.equal(g('OUT', '재산세 납부'), '관리비');
  assert.equal(guessItem(linesOf({ name: '주차장 기금', items: [] }), { direction: 'IN', memo: '헌금' }).name, '수입'); // 양식에 없는 통장은 그대로 기본 줄
});

test('교구 양식 기본 줄: 2차 헌금 · 성소 후원회비(미사예물은 기타) · 퇴직적립금', async () => {
  const { itemsOf: linesOf } = await import('../public/js/shared/items.js');
  const names = (name) => linesOf({ name, items: [] }).map((i) => `${i.direction}:${i.name}`).join(',');
  assert.equal(names('2차 헌금'), 'IN:2차헌금,IN:수입이자,OUT:교구납부,OUT:기타'); // 2026년 6월말 결산서 그대로
  assert.equal(names('성소 후원회비'), 'IN:회비,IN:수입이자,IN:기타,OUT:교구 납부,OUT:기타');
  assert.equal(names('퇴직적립금'), 'IN:적립금,IN:수입이자,OUT:퇴직금');
  assert.equal(names('본당 발전 및 성전 보수 기금'), 'IN:재산조성비,IN:수입이자,IN:본당발전기금,IN:기타,OUT:관리비,OUT:기타');
  const g = (acc, direction, memo) => guessItem(linesOf({ name: acc, items: [] }), { direction, memo }).name;
  assert.equal(g('2차 헌금', 'IN', '자선주일'), '2차헌금');
  assert.equal(g('2차 헌금', 'IN', '본당발전 2차헌금'), '2차헌금');
  assert.equal(g('2차 헌금', 'OUT', '본당발전 2차헌금 특별회계 전입'), '기타'); // 본당발전 몫은 기타
  assert.equal(g('2차 헌금', 'OUT', '해외원조주일 송금'), '교구납부');
  assert.equal(g('2차 헌금', 'OUT', '자선주일 교구 송금'), '교구납부');
  assert.equal(g('2차 헌금', 'OUT', '기타'), '기타');
  assert.equal(g('성소 후원회비', 'IN', '11월 후원회비'), '회비');
  assert.equal(g('성소 후원회비', 'IN', '성소 미사예물'), '기타');
  assert.equal(g('성소 후원회비', 'IN', '미사 예물'), '기타');
  assert.equal(g('성소 후원회비', 'IN', '예금 이자'), '수입이자');
});


test('2차 헌금: 초남이성지 지출은 기타 (수입에는 기타 줄이 없어 2차헌금)', async () => {
  const { itemsOf: linesOf } = await import('../public/js/shared/items.js');
  const items = linesOf({ name: '2차 헌금', items: [] });
  assert.equal(guessItem(items, { direction: 'IN', memo: '초남이성지 2차헌금' }).name, '2차헌금');
  assert.equal(guessItem(items, { direction: 'OUT', memo: '초남이 성지 송금' }).name, '기타');
  assert.equal(guessItem(items, { direction: 'OUT', memo: '성소주일 교구 송금' }).name, '교구납부');
});

test('불우이웃돕기는 관리 운영비가 아니라 기타', async () => {
  const { itemsOf: linesOf } = await import('../public/js/shared/items.js');
  const fund = linesOf({ name: '본당발전기금', items: [] });
  assert.equal(guessItem(fund, { direction: 'OUT', memo: '불우이웃돕기' }).name, '기타');
  assert.equal(guessItem(fund, { direction: 'OUT', memo: '불우 이웃 돕기 성금' }).name, '기타');
  assert.equal(guessItem(fund, { direction: 'OUT', memo: '보일러 수리' }).name, '관리비');
  const second = linesOf({ name: '2차 헌금', items: [] });
  assert.equal(guessItem(second, { direction: 'OUT', memo: '이웃돕기 송금' }).name, '기타');
});

test('성탄나눔후원은 본당발전기금이 아니라 기타 (사용자 2026-12-17)', async () => {
  const { itemsOf: linesOf } = await import('../public/js/shared/items.js');
  const fund = linesOf({ name: '본당발전기금', items: [] });
  const g = (memo) => guessItem(fund, { direction: 'IN', memo }).name;
  assert.equal(g('성탄나눔후원'), '기타');
  assert.equal(g('성탄나눔후원(4건)'), '기타');
  assert.equal(g('성탄 나눔 후원금'), '기타');
  assert.equal(g('본당발전기금(진성국 결혼)'), '본당발전기금');
  assert.equal(g('11월 본당발전 2차헌금'), '본당발전기금');
  assert.equal(g('12월 재산조성비'), '재산조성비');
  // 예전에 정해 둔 줄에 기타가 없으면 그대로 본당발전기금
  const old = [{ id: 1, direction: 'IN', name: '본당발전기금' }, { id: 2, direction: 'IN', name: '수입이자' }];
  assert.equal(guessItem(old, { direction: 'IN', memo: '성탄나눔후원' }).name, '본당발전기금');
});

test('교구보고: 성소 후원 정기예탁은 성소 후원회비에 합침, 둘 사이 이체는 뺌 (사용자 2026-12-31)', async () => {
  const { mergeDeposits, depositsOf } = await import('../public/js/shared/items.js');
  const row = (id, date, direction, amount, x = {}) => ({ id, date, kind: 'NORMAL', direction, amount, ...x });
  const move = (id, direction, counterpartName) => row(id, '2027-03-06', direction, 6000, { kind: 'TRANSFER', counterpartName });
  const accounts = [
    { id: 18, name: '성소후원정기예탁', prev: 6000, end: 179, items: [], rows: [row(5, '2027-03-06', 'IN', 179, { memo: '이자' }), move(6, 'OUT', '성소후원회')] },
    { id: 1, name: '본당발전기금', prev: 10, end: 10, items: [], rows: [] },
    { id: 24, name: '성소후원회', prev: 1000, end: 7050, items: [{ id: 10 }], carryIn: null, rows: [row(9, '2027-04-01', 'IN', 50), move(7, 'IN', '성소후원정기예탁')] },
    { id: 19, name: '애령회정기예탁', prev: 3, end: 3, items: [], rows: [] },
  ];
  const list = mergeDeposits(accounts);
  assert.deepEqual(list.map((a) => a.id), [1, 24, 19]); // 다른 정기예탁은 그대로
  const s = list.find((a) => a.id === 24);
  assert.equal(s.prev, 7000);
  assert.equal(s.end, 7229);
  assert.deepEqual(s.rows.map((t) => t.id), [5, 9]);
  assert.equal(s.prev + s.rows.reduce((n, t) => n + (t.direction === 'IN' ? t.amount : -t.amount), 0), s.end);
  assert.equal(accounts[2].prev, 1000); // 원래 자료(월말결산서)는 그대로
  assert.deepEqual(depositsOf(accounts[2], accounts).map((a) => a.id), [18]);
  // 성소 후원회비 통장이 없으면 정기예탁은 그대로 나온다
  assert.deepEqual(mergeDeposits([accounts[0]]).map((a) => a.id), [18]);
});
