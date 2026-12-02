// 설정 조회·변경: 성당 정보, 통장, 예산과목, 결재선
// 모든 변경은 감사 로그와 같은 batch 로 저장한다.
import { ApiError, json, readJson } from '../lib/http.js';
import { auditRowStatement, auditStatement, readRowJson } from '../lib/db.js';
import {
  accountInput, amount, approvalTitles, array, bad, bool, id as parseId, noDuplicates, oneOf, parishInput,
  subjectInput, text, FUND_CODES, SUBJECT_KINDS,
} from '../lib/validate.js';

import { count, massTime, MASS_KINDS } from './journal.js';
import { APPROVAL_DOCS } from '../lib/approvals.js';
import { RESERVED_ITEM_NAMES } from '../../js/shared/items.js';

const FUND_ID = { GENERAL: 1, SPECIAL: 2 };

export async function getSettings({ env }) {
  const db = env.DB;
  const [parish, funds, accounts, subjects, approvals, flags, schedule, journalStart, items] = await db.batch([
    db.prepare('SELECT parish_name, start_date, writer_name, setup_completed FROM parish_settings WHERE id = 1'),
    db.prepare('SELECT id, code, name FROM funds ORDER BY sort_order'),
    db.prepare(
      `SELECT a.id, f.code AS fund_code, a.name, a.bank_name, a.account_no, a.opening_balance,
              a.sort_order, a.is_active, a.is_cash, a.divider_after, a.carry_in,
              (SELECT COUNT(*) FROM transactions t WHERE t.account_id = a.id) AS tx_count
       FROM accounts a JOIN funds f ON f.id = a.fund_id
       ORDER BY f.sort_order, a.sort_order, a.id`
    ),
    db.prepare(
      `SELECT s.id, s.kind, s.parent_id, s.code, s.name, s.sort_order, s.is_active, s.allow_deduction, s.is_equipment,
              (SELECT COUNT(*) FROM transactions t WHERE t.subject_id = s.id) AS tx_count
       FROM budget_subjects s ORDER BY s.kind DESC, s.sort_order, s.id`
    ),
    db.prepare('SELECT doc, titles FROM doc_approvals'),
    db.prepare(
      `SELECT EXISTS (SELECT 1 FROM transactions) AS has_tx,
              EXISTS (SELECT 1 FROM daily_closings WHERE status = 'CLOSED') AS has_closed`
    ),
    db.prepare('SELECT id, weekday, mass_time, name, kind FROM mass_schedule ORDER BY weekday, mass_time, id'),
    db.prepare('SELECT start_households, start_members, offering_subject_id FROM journal_settings WHERE id = 1'),
    db.prepare(`SELECT i.id, i.account_id, i.direction, i.name, i.opening_amount, (SELECT COUNT(*) FROM tx_items x WHERE x.item_id = i.id) AS tx_count
                FROM account_items i ORDER BY i.account_id, i.direction, i.sort_order, i.id`),
  ]);
  const p = parish.results[0] ?? null;
  const f = flags.results[0];
  return json({
    setupCompleted: p ? p.setup_completed === 1 : false,
    parish: p && { parishName: p.parish_name, startDate: p.start_date, writerName: p.writer_name },
    funds: funds.results,
    accounts: accounts.results.map((a) => ({
      id: a.id, fundCode: a.fund_code, name: a.name, bankName: a.bank_name, accountNo: a.account_no,
      openingBalance: a.opening_balance, sortOrder: a.sort_order, isActive: a.is_active === 1, isCash: a.is_cash === 1,
      dividerAfter: a.divider_after === 1, txCount: a.tx_count,
      carryIn: a.carry_in, // 개시한 해의 전년도 이월금 (null = 적지 않음)
      // 월말결산서 내역 줄 (수입 줄 → 지출 줄, 정한 순서). openingAmount = 개시 전 누계
      items: items.results.filter((i) => i.account_id === a.id)
        .map((i) => ({ id: i.id, direction: i.direction, name: i.name, openingAmount: i.opening_amount, txCount: i.tx_count })),
    })),
    subjects: subjects.results.map((s) => ({
      id: s.id, kind: s.kind, parentId: s.parent_id, code: s.code, name: s.name,
      sortOrder: s.sort_order, isActive: s.is_active === 1, txCount: s.tx_count,
      allowDeduction: s.allow_deduction === 1, // 수입 차감(−) 허용 (봉헌권 등)
      isEquipment: s.is_equipment === 1, // 비품 과목: 이 과목으로 지출하면 비품대장에도 올릴 수 있음
    })),
    // 서류별 결재란 { journal: [직함], daily: [...], ... } — 빈 배열이면 그 서류에는 결재란이 없다
    approvals: Object.fromEntries(APPROVAL_DOCS.map((d) => [d, JSON.parse(approvals.results.find((r) => r.doc === d)?.titles ?? '[]')])),
    massSchedule: schedule.results.map((m) => ({ id: m.id, weekday: m.weekday, time: m.mass_time, name: m.name, kind: m.kind })),
    journalStart: {
      households: journalStart.results[0]?.start_households ?? 0,
      members: journalStart.results[0]?.start_members ?? 0,
      offeringSubjectId: journalStart.results[0]?.offering_subject_id ?? null, // 주일미사 1인당 헌금에 쓰는 주일헌금 과목
      saved: Boolean(journalStart.results[0]),
    },
    // 화면에서 잠긴 항목을 미리 안내하기 위한 정보 (실제 차단은 DB 트리거)
    locks: { startDate: f.has_tx === 1, openingBalance: f.has_closed === 1 },
  });
}

async function requireSetup(db) {
  const done = await db.prepare('SELECT setup_completed FROM parish_settings WHERE id = 1').first('setup_completed');
  if (done !== 1) throw new ApiError(409, 'SETUP_REQUIRED', '최초 설정을 먼저 완료하세요.');
}

async function requireRow(db, table, id, label) {
  const before = await readRowJson(db, table, id);
  if (before == null) throw new ApiError(404, 'NOT_FOUND', `${label}을(를) 찾을 수 없습니다.`);
  return before;
}

// ---- 성당 정보 ----

export async function updateParish({ request, env, actor }) {
  const db = env.DB;
  await requireSetup(db);
  const input = parishInput(await readJson(request));
  const before = await readRowJson(db, 'parish_settings', 1);
  await db.batch([
    db.prepare(
      `UPDATE parish_settings SET parish_name = ?, start_date = ?, writer_name = ?, updated_at = ?, updated_by = ?
       WHERE id = 1`
    ).bind(input.parishName, input.startDate, input.writerName, new Date().toISOString(), actor.email),
    auditRowStatement(db, { actor: actor.email, action: 'UPDATE', table: 'parish_settings', id: 1, beforeJson: before }),
  ]);
  return json({ ok: true });
}

// ---- 통장 ----

export async function createAccount({ request, env, actor }) {
  const db = env.DB;
  await requireSetup(db);
  const a = accountInput(await readJson(request));
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(
      `INSERT INTO accounts (fund_id, name, bank_name, account_no, opening_balance, is_cash, sort_order,
                             created_at, created_by, updated_at, updated_by)
       VALUES (?1, ?2, ?3, ?4, ?5, ?8, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM accounts WHERE fund_id = ?1),
               ?6, ?7, ?6, ?7)`
    ).bind(FUND_ID[a.fundCode], a.name, a.bankName, a.accountNo, a.openingBalance, now, actor.email, a.isCash ? 1 : 0),
    auditRowStatement(db, { actor: actor.email, action: 'CREATE', table: 'accounts', id: 'last' }),
  ]);
  return json({ ok: true }, 201);
}

export async function updateAccount({ request, env, actor, params }) {
  const db = env.DB;
  await requireSetup(db);
  const id = parseId(params.id, '통장 번호');
  const body = await readJson(request);
  const a = accountInput(body);
  const isActive = bool(body.isActive, '사용 여부');
  const before = await requireRow(db, 'accounts', id, '통장');
  await db.batch([
    db.prepare(
      `UPDATE accounts SET fund_id = ?, name = ?, bank_name = ?, account_no = ?, opening_balance = ?,
              is_cash = ?, is_active = ?, updated_at = ?, updated_by = ?
       WHERE id = ?`
    ).bind(FUND_ID[a.fundCode], a.name, a.bankName, a.accountNo, a.openingBalance, a.isCash ? 1 : 0, isActive ? 1 : 0,
      new Date().toISOString(), actor.email, id),
    auditRowStatement(db, { actor: actor.email, action: 'UPDATE', table: 'accounts', id, beforeJson: before }),
  ]);
  return json({ ok: true });
}

export async function deleteAccount({ env, actor, params }) {
  const db = env.DB;
  await requireSetup(db);
  const id = parseId(params.id, '통장 번호');
  const before = await requireRow(db, 'accounts', id, '통장');
  await db.batch([
    db.prepare('DELETE FROM accounts WHERE id = ?').bind(id),
    auditStatement(db, { actor: actor.email, entity: 'accounts', entityId: id, action: 'DELETE', before: JSON.parse(before) }),
  ]);
  return json({ ok: true });
}

/** 결산서 통장 표에서 이 통장 아래 굵은 선 켜기 · 끄기 */
export async function setAccountDivider({ request, env, actor, params }) {
  const db = env.DB;
  await requireSetup(db);
  const id = parseId(params.id, '통장 번호');
  const on = bool((await readJson(request))?.on, '굵은 선');
  const before = await requireRow(db, 'accounts', id, '통장');
  await db.batch([
    db.prepare('UPDATE accounts SET divider_after = ?, updated_at = ?, updated_by = ? WHERE id = ?')
      .bind(on ? 1 : 0, new Date().toISOString(), actor.email, id),
    auditRowStatement(db, { actor: actor.email, action: 'UPDATE', table: 'accounts', id, beforeJson: before }),
  ]);
  return json({ ok: true });
}

/**
 * PUT /api/accounts/:id/items { carryIn, items: [{ id?, direction, name, openingAmount }] } : 그 통장의 월말결산서 내역 줄을 통째로 바꾼다.
 * carryIn = 개시한 해의 전년도 이월금 (빈 값이면 적지 않음), openingAmount = 개시 전 누계.
 * 보낸 순서가 결산서 순서. id 가 있는 줄은 이름 · 순서만 바뀌고(고른 거래는 그대로), 빠진 줄은 지운다(그 줄을 고른 거래는 다시 짐작).
 */
export async function setAccountItems({ request, env, actor, params }) {
  const db = env.DB;
  await requireSetup(db);
  const accountId = parseId(params.id, '통장 번호');
  await requireRow(db, 'accounts', accountId, '통장');
  const body = await readJson(request);
  const carryIn = body?.carryIn === '' || body?.carryIn == null ? null : amount(body.carryIn, '전년도 이월금', { allowZero: true });
  const list = array(body?.items, '내역', { max: 60 }).map((x) => ({
    id: x?.id ? parseId(x.id, '내역 번호') : null,
    direction: oneOf(x?.direction, ['IN', 'OUT'], '수입/지출 구분'),
    name: text(x?.name, '내역 이름', { max: 30 }),
    openingAmount: x?.openingAmount ? amount(x.openingAmount, '개시 전 누계', { allowZero: true }) : 0,
  }));
  for (const dir of ['IN', 'OUT']) noDuplicates(list.filter((x) => x.direction === dir).map((x) => x.name.replace(/\s/g, '')), dir === 'IN' ? '수입 내역' : '지출 내역');
  const reserved = list.find((x) => RESERVED_ITEM_NAMES.includes(x.name.replace(/\s/g, '')));
  if (reserved) throw bad(`'${reserved.name}' 줄은 결산서에 따로 있어 내역으로 쓸 수 없습니다.`, 'RESERVED_ITEM');
  const { results: existing } = await db.prepare('SELECT id, direction FROM account_items WHERE account_id = ?').bind(accountId).all();
  const known = new Map(existing.map((r) => [r.id, r.direction]));
  for (const x of list) {
    if (x.id && known.get(x.id) !== x.direction) throw bad('내역 줄이 바뀌었습니다. 화면을 새로고침하세요.', 'STALE_ITEM');
  }
  const keep = new Set(list.filter((x) => x.id).map((x) => x.id));
  const now = new Date().toISOString();
  await db.batch([
    ...existing.filter((r) => !keep.has(r.id)).map((r) => db.prepare('DELETE FROM account_items WHERE id = ?').bind(r.id)),
    ...list.map((x, i) => (x.id
      ? db.prepare('UPDATE account_items SET name = ?, opening_amount = ?, sort_order = ?, updated_at = ?, updated_by = ? WHERE id = ?')
        .bind(x.name, x.openingAmount, i + 1, now, actor.email, x.id)
      : db.prepare(`INSERT INTO account_items (account_id, direction, name, opening_amount, sort_order, updated_at, updated_by)
                    VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(accountId, x.direction, x.name, x.openingAmount, i + 1, now, actor.email))),
    db.prepare('UPDATE accounts SET carry_in = ? WHERE id = ?').bind(carryIn, accountId),
    auditStatement(db, { actor: actor.email, entity: 'account_items', entityId: accountId, action: 'UPDATE',
      after: { carryIn, items: list.map((x) => `${x.direction}:${x.name}:${x.openingAmount}`) } }),
  ]);
  return json({ ok: true });
}

export async function reorderAccounts({ request, env, actor }) {
  const db = env.DB;
  await requireSetup(db);
  const body = await readJson(request);
  const fundCode = oneOf(body?.fundCode, FUND_CODES, '회계 구분');
  const ids = await validateReorder(db, body?.ids, 'SELECT id FROM accounts WHERE fund_id = ?', FUND_ID[fundCode]);
  await db.batch(reorderStatements(db, 'accounts', ids, { actor: actor.email, group: fundCode }));
  return json({ ok: true });
}

// ---- 예산과목 ----

export async function createSubject({ request, env, actor }) {
  const db = env.DB;
  await requireSetup(db);
  const s = subjectInput(await readJson(request));
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(
      `INSERT INTO budget_subjects (kind, name, sort_order, created_at, created_by, updated_at, updated_by)
       VALUES (?1, ?2, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM budget_subjects WHERE kind = ?1),
               ?3, ?4, ?3, ?4)`
    ).bind(s.kind, s.name, now, actor.email),
    auditRowStatement(db, { actor: actor.email, action: 'CREATE', table: 'budget_subjects', id: 'last' }),
  ]);
  return json({ ok: true }, 201);
}

export async function updateSubject({ request, env, actor, params }) {
  const db = env.DB;
  await requireSetup(db);
  const id = parseId(params.id, '과목 번호');
  const body = await readJson(request);
  const s = subjectInput(body);
  const isActive = bool(body.isActive, '사용 여부');
  // 수입 차감(−) 허용: 수입 과목만. 보내지 않으면 그대로 둔다
  const allowDeduction = body.allowDeduction == null ? null : (bool(body.allowDeduction, '차감 허용') && s.kind === 'INCOME' ? 1 : 0);
  // 비품 과목: 지출 과목만. 보내지 않으면 그대로 둔다
  const isEquipment = body.isEquipment == null ? null : (bool(body.isEquipment, '비품 과목') && s.kind === 'EXPENSE' ? 1 : 0);
  const before = await requireRow(db, 'budget_subjects', id, '과목');
  await db.batch([
    db.prepare(
      `UPDATE budget_subjects SET kind = ?, name = ?, is_active = ?,
              allow_deduction = CASE WHEN ? = 'EXPENSE' THEN 0 ELSE COALESCE(?, allow_deduction) END,
              is_equipment = CASE WHEN ? = 'INCOME' THEN 0 ELSE COALESCE(?, is_equipment) END,
              updated_at = ?, updated_by = ? WHERE id = ?`
    ).bind(s.kind, s.name, isActive ? 1 : 0, s.kind, allowDeduction, s.kind, isEquipment, new Date().toISOString(), actor.email, id),
    auditRowStatement(db, { actor: actor.email, action: 'UPDATE', table: 'budget_subjects', id, beforeJson: before }),
  ]);
  return json({ ok: true });
}

export async function deleteSubject({ env, actor, params }) {
  const db = env.DB;
  await requireSetup(db);
  const id = parseId(params.id, '과목 번호');
  const before = await requireRow(db, 'budget_subjects', id, '과목');
  await db.batch([
    db.prepare('DELETE FROM budget_subjects WHERE id = ?').bind(id),
    auditStatement(db, { actor: actor.email, entity: 'budget_subjects', entityId: id, action: 'DELETE', before: JSON.parse(before) }),
  ]);
  return json({ ok: true });
}

export async function reorderSubjects({ request, env, actor }) {
  const db = env.DB;
  await requireSetup(db);
  const body = await readJson(request);
  const kind = oneOf(body?.kind, SUBJECT_KINDS, '수입/지출 구분');
  const ids = await validateReorder(db, body?.ids, 'SELECT id FROM budget_subjects WHERE kind = ?', kind);
  await db.batch(reorderStatements(db, 'budget_subjects', ids, { actor: actor.email, group: kind }));
  return json({ ok: true });
}

// ---- 결재선 ----

/** PUT /api/approvals/:doc { titles } : 그 서류의 결재란. 빈 목록이면 결재란을 넣지 않는다 */
export async function updateDocApproval({ request, env, actor, params }) {
  const db = env.DB;
  await requireSetup(db);
  const doc = oneOf(params.doc, APPROVAL_DOCS, '서류');
  const titles = approvalTitles((await readJson(request))?.titles, { allowEmpty: true });
  const before = await db.prepare('SELECT titles FROM doc_approvals WHERE doc = ?').bind(doc).first('titles');
  await db.batch([
    db.prepare('INSERT OR REPLACE INTO doc_approvals (doc, titles) VALUES (?, ?)').bind(doc, JSON.stringify(titles)),
    auditStatement(db, {
      actor: actor.email, entity: 'doc_approvals', entityId: doc, action: 'UPDATE',
      before: before ? JSON.parse(before) : null, after: titles,
    }),
  ]);
  return json({ ok: true, titles });
}

// ---- 사목일지: 요일별 기본 미사 · 시작 총원 ----

export async function updateMassSchedule({ request, env, actor }) {
  const db = env.DB;
  await requireSetup(db);
  const items = array((await readJson(request))?.items, '기본 미사', { max: 100 }).map((m, i) => {
    const weekday = Number(m?.weekday);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw new ApiError(400, 'INVALID_INPUT', `${i + 1}번째 줄의 요일이 올바르지 않습니다.`);
    return {
      weekday,
      time: massTime(m?.time, `${i + 1}번째 줄의 시간`, { required: true }),
      name: text(m?.name, `${i + 1}번째 줄의 미사 이름`, { max: 30, required: false }),
      kind: oneOf(m?.kind, MASS_KINDS, `${i + 1}번째 줄의 구분`),
    };
  });
  const { results: before } = await db.prepare('SELECT weekday, mass_time, name, kind FROM mass_schedule ORDER BY weekday, mass_time, id').all();
  await db.batch([
    db.prepare('DELETE FROM mass_schedule'),
    ...items.map((m) => db.prepare('INSERT INTO mass_schedule (weekday, mass_time, name, kind) VALUES (?, ?, ?, ?)')
      .bind(m.weekday, m.time, m.name, m.kind)),
    auditStatement(db, { actor: actor.email, entity: 'mass_schedule', entityId: null, action: 'UPDATE', before, after: items }),
  ]);
  return json({ ok: true, count: items.length });
}

export async function updateJournalSettings({ request, env, actor }) {
  const db = env.DB;
  await requireSetup(db);
  const body = await readJson(request);
  const households = count(body?.households, '시작 세대 수', 10000000);
  const members = count(body?.members, '시작 인원', 10000000);
  const before = await db.prepare('SELECT start_households, start_members FROM journal_settings WHERE id = 1').first();
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(
      `INSERT INTO journal_settings (id, start_households, start_members, updated_at, updated_by) VALUES (1, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET start_households = excluded.start_households, start_members = excluded.start_members,
         updated_at = excluded.updated_at, updated_by = excluded.updated_by`
    ).bind(households, members, now, actor.email),
    auditStatement(db, { actor: actor.email, entity: 'journal_settings', entityId: 1, action: 'UPDATE', before, after: { households, members } }),
  ]);
  return json({ ok: true });
}

/** PUT /api/journal-settings/offering {subjectId} : 주일미사 1인당 헌금에 쓰는 주일헌금 과목 (null 이면 안 씀) */
export async function updateOfferingSubject({ request, env, actor }) {
  const db = env.DB;
  await requireSetup(db);
  const body = await readJson(request);
  const subjectId = body?.subjectId == null || body.subjectId === '' ? null : parseId(body.subjectId, '주일헌금 과목');
  if (subjectId != null) {
    const kind = await db.prepare('SELECT kind FROM budget_subjects WHERE id = ?').bind(subjectId).first('kind');
    if (kind !== 'INCOME') throw bad('주일헌금 과목은 수입 과목에서 고르세요.');
  }
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(
      `INSERT INTO journal_settings (id, offering_subject_id, updated_at, updated_by) VALUES (1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET offering_subject_id = excluded.offering_subject_id, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
    ).bind(subjectId, now, actor.email),
    auditStatement(db, { actor: actor.email, entity: 'journal_settings', entityId: 1, action: 'UPDATE', after: { offeringSubjectId: subjectId } }),
  ]);
  return json({ ok: true });
}

// ---- 공용: 순서 변경 ----

/** 요청한 id 목록이 해당 그룹의 전체 id 와 정확히 같은지 확인 */
async function validateReorder(db, rawIds, sql, groupValue) {
  const ids = array(rawIds, '순서', { min: 1, max: 300 }).map((v) => parseId(v));
  noDuplicates(ids, '번호');
  const { results } = await db.prepare(sql).bind(groupValue).all();
  const existing = new Set(results.map((r) => r.id));
  if (existing.size !== ids.length || ids.some((v) => !existing.has(v))) {
    throw new ApiError(409, 'STALE', '목록이 변경되었습니다. 화면을 새로고침한 뒤 다시 시도하세요.');
  }
  return ids;
}

function reorderStatements(db, table, ids, { actor, group }) {
  return [
    ...ids.map((id, i) => db.prepare(`UPDATE ${table} SET sort_order = ? WHERE id = ?`).bind(i + 1, id)),
    auditStatement(db, { actor, entity: table, entityId: null, action: 'REORDER', after: { group, ids } }),
  ];
}
