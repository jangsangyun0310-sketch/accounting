// 결산서 (특별회계): 주간결산서 · 월말결산서 · 금전출납부 · 총계정원장 · 봉헌자 조회 A4 미리보기와 인쇄
// 과목이 없고 통장이 과목 역할. 월 서류 셋은 결재란 하나를 함께 쓰고(설정의 '결산서' 결재란), 첫 장에만 인쇄된다.
// 월말결산서는 교구 특별회계 결산서 양식: 통장마다 정해 둔 내역 줄 × 전월누계 · 금월액 · 누계 · 비고.
// 비고에는 그 줄 거래의 내용이 저절로 들어가고, 고쳐 적으면 저장된다.
// 주간결산서(주일~토요일)는 결재란을 따로 둔다.
// 서류마다 따로 인쇄해서 따로 서명받는다.
import { href } from './base.js';
import { api, esc } from './api.js';
import { initPage, toast, reportHeadHtml } from './ui.js';
import { formatWon, sumAmounts } from './shared/money.js';
import { addDays, formatDateTimeKST, formatKoreanDate, todayKST } from './shared/dates.js';
import { downloadXlsx, paperSheet } from './excel.js';
import { itemFor, itemsOf } from './shared/items.js';
import { editAccountItems } from './items-editor.js';

const $ = (id) => document.getElementById(id);

const TYPES = {
  daily: { title: '일일결산서', name: '일일결산서' }, // 마감한 날만
  week: { title: '주간결산서', name: '주간결산서' },
  month: { title: '월말결산서', name: '월말결산서' },
  diocese: { title: '교구보고', name: '교구보고' }, // 교구 특별회계 결산서 양식
  cashbook: { title: '금전출납부', name: '금전출납부' },
  gl: { title: '총계정원장', name: '총계정원장' },
  donors: { name: '봉헌자 조회' }, // 봉헌자별 1년 내역 (연말정산 준비)
};
let type = 'daily';
let autoDay = false; // 날짜 없이 결산서를 열었음: 오늘이 아직 마감 전이면 마지막 마감일을 보여 준다
let monthReport = null; // 기간 하나의 통장별 내역 (금전출납부 · 총계정원장은 그 달, 주간결산서는 그 주, 월말결산서는 1월부터 그 달까지)
let accountOrder = [];  // 설정의 통장 순서 (통장 id)
let notesDirty = false; // 월말결산서 비고를 고치고 아직 저장하지 않음

// 고르는 단위: 주(주일 날짜) · 달(YYYY-MM) · 해(YYYY)
const unitOf = (t) => ({ donors: 'year', week: 'week', daily: 'day' }[t] ?? 'month');
const isMonthly = (t) => unitOf(t) === 'month';
const isYearToDate = (t) => t === 'month' || t === 'diocese'; // 1월부터 그 달까지 불러오고 비고가 있는 서류
const currentValue = () => $(unitOf(type)).value;
const sundayOf = (d) => addDays(d, -new Date(`${d}T00:00:00Z`).getUTCDay());
const monthEnd = (ym) => addDays(`${addDays(`${ym}-01`, 31).slice(0, 7)}-01`, -1);
const md = (d) => `${d.slice(5, 7)}.${d.slice(8, 10)}`;
const sumBy = (rows, key) => sumAmounts(rows.map((x) => x[key]));

/** 결산서 종류와 달(YYYY-MM) 또는 해(YYYY)를 정하고 불러온다 */
async function load(nextType, value) {
  type = nextType;
  document.querySelectorAll('#report-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.type === type));
  const unit = unitOf(type);
  for (const u of ['day', 'week', 'month', 'year']) $(u).hidden = u !== unit;
  $('now').textContent = { day: '오늘', week: '이번 주', month: '이번 달', year: '올해' }[unit];
  if (unit === 'year' && ![...$('year').options].some((o) => o.value === value)) $('year').append(new Option(`${value}년`, value));
  $(unit).value = value;
  history.replaceState(null, '', `?type=${type}&${unit}=${value}`);

  if (type === 'donors') {
    const r = await api(`/api/reports/donors?year=${value}`);
    if (type === 'donors' && String(r.year) === currentValue()) {
      donorsReport = r;
      donorsView = 'list';
      renderDonors();
    }
  } else {
    const keyOf = (t, v) => `${isYearToDate(t) ? 'ms' : unitOf(t)}:${v}`;
    const key = keyOf(type, value);
    if (monthReport?.key !== key) {
      const [from, to, doc] = unit === 'day' ? [value, value, 'month'] : unit === 'week' ? [value, addDays(value, 6), 'week']
        : isYearToDate(type) ? [`${value.slice(0, 4)}-01-01`, monthEnd(value), 'month'] : [`${value}-01`, monthEnd(value), 'month'];
      const [r, n] = await Promise.all([api(`/api/reports/accounts?from=${from}&to=${to}&doc=${doc}`),
        isYearToDate(type) ? api(`/api/reports/month-notes?month=${value}`) : null]);
      monthReport = { ...r, key, notes: n?.notes ?? [] };
      notesDirty = false;
    }
    if (monthReport.key === keyOf(type, currentValue())) render();
  }
  fitPaper();
}

// 휴대폰: A4 용지를 화면 폭에 맞춰 줄여 한눈에 보이게 (손가락으로 벌리면 확대). 인쇄할 때는 원래 크기
function fitPaper() {
  const paper = $('paper');
  paper.style.zoom = '';
  const room = document.documentElement.clientWidth - 16;
  if (room < 720 && paper.offsetWidth > room) paper.style.zoom = String(room / paper.offsetWidth);
}
addEventListener('resize', fitPaper);
addEventListener('beforeprint', () => { $('paper').style.zoom = ''; });
addEventListener('afterprint', fitPaper);

/** 이전·다음 (한 주 / 한 달 / 한 해) */
function shift(dir) {
  const v = currentValue();
  if (unitOf(type) === 'day') return addDays(v, dir);
  if (unitOf(type) === 'week') return addDays(v, dir * 7);
  if (isMonthly(type)) return addDays(`${v}-01`, dir > 0 ? 31 : -1).slice(0, 7);
  return String(Number(v) + dir);
}
const nowValue = () => ({ day: todayKST(), week: sundayOf(todayKST()), month: todayKST().slice(0, 7), year: todayKST().slice(0, 4) })[unitOf(type)];

// ---------------------------------------------------------------- 주간결산서 · 월말결산서 · 금전출납부 · 총계정원장

/** 특별회계 통장만 (예전 일반회계 통장이 남아 있어도 빼고). 특별회계가 하나도 없으면 전부 */
function fundAccounts(r) {
  const special = r.accounts.filter((a) => a.fundCode === 'SPECIAL');
  return special.length ? special : r.accounts;
}

function render() {
  $('save-notes').hidden = !isYearToDate(type);
  if (type === 'month') return renderMonthSheet();
  if (type === 'diocese') return renderDiocese();
  if (type === 'daily') return renderDaily();
  const r = monthReport;
  const closed = r.status === 'CLOSED';
  const week = type === 'week';
  const info = TYPES[type];
  document.title = `${info.name} ${week ? r.from : r.from.slice(0, 7)} - 본당살림`;
  $('state').innerHTML = closed
    ? `<span class="pill closed">마감 완료</span> <span class="muted">이 ${week ? '주' : '달'}의 모든 날이 마감되었습니다.</span>`
    : `<span class="pill open">미마감 포함</span> <span class="muted">마감되지 않은 날이 있어 가결산으로 출력됩니다.
        (마지막 마감일: ${r.closedThrough ? formatKoreanDate(r.closedThrough) : '없음'})</span>`;
  $('warning').innerHTML = '';
  const body = week
    ? `${monthTable(r, '전주이월')}<h2>주간 거래내역</h2>${cashbookTable(r, { carry: '전주이월', foot: '주 계', none: '이 주에' })}`
    : { month: monthTable, cashbook: cashbookTable, gl: ledgerSections }[type](r);
  $('paper').innerHTML = `
    <article class="report ${closed ? '' : 'provisional'}">
      ${closed ? '' : '<div class="watermark" aria-hidden="true">가결산</div>'}
      ${reportHeadHtml(`
          <h1 class="one-line">특별회계 ${info.title}${closed ? '' : ' <small>(가결산)</small>'}</h1>
          <table class="r-meta">
            <tr><th>성 당</th><td>${esc(r.parishName)}</td></tr>
            <tr><th>기 간</th><td>${periodText(r.from, r.to, week)}</td></tr>
          </table>`, r.approvalSteps, week ? 'week' : 'month')}
      ${body}
    </article>`;
  fillPage();
}

// ---------------------------------------------------------------- 일일결산서 (마감한 날만)
// 통장마다 전일잔액 · 수입 · 지출 · (이체) · 금일잔액, 합계 + 그날 거래내역. 결재란은 월말결산서와 같은 결산서 결재란.

function renderDaily() {
  const r = monthReport;
  const day = r.from;
  document.title = `일일결산서 ${day} - 본당살림`;
  $('warning').innerHTML = '';
  const auto = autoDay;
  autoDay = false;
  if (r.status !== 'CLOSED' && auto && r.closedThrough && r.closedThrough < day) {
    load('daily', r.closedThrough);
    return;
  }
  if (r.status !== 'CLOSED') {
    $('state').innerHTML = `<span class="pill open">마감 전</span> <span class="muted">일일결산서는 마감한 날만 나옵니다.
      (마지막 마감일: ${r.closedThrough ? formatKoreanDate(r.closedThrough) : '없음'})</span>`;
    $('paper').innerHTML = `<p class="muted">${formatKoreanDate(day)}은(는) 아직 마감하지 않았습니다.
      <a href="${href(`/closing?date=${day}`)}">일 마감 화면</a>에서 마감하면 일일결산서가 나옵니다.</p>`;
    return;
  }
  $('state').innerHTML = '<span class="pill closed">마감 완료</span>';
  $('paper').innerHTML = `
    <article class="report">
      ${reportHeadHtml(`
          <h1 class="one-line">특별회계 일일결산서</h1>
          <table class="r-meta">
            <tr><th>성 당</th><td>${esc(r.parishName)}</td></tr>
            <tr><th>일 자</th><td>${formatKoreanDate(day)}</td></tr>
          </table>`, r.approvalSteps, 'month')}
      ${monthTable(r, '전일잔액', '금일잔액')}
      <h2>일일 거래내역</h2>
      ${cashbookTable(r, { carry: '전일잔액', foot: '일 계', none: '이 날에', noDate: true })}
    </article>`;
  // 남으면 키워 채우고, 넘치면 줄여서라도 늘 A4 한 장에 (일일결산서는 한 장 — 85% 하한 없음)
  measured(() => scaleToPage($('paper').querySelector('article.report'), { shrink: true, minZoom: 0 }));
}

// ---------------------------------------------------------------- 한 장에 꽉 차게
// 내용이 A4 한 장보다 적으면 마지막 표에 빈 줄을 넣어 쪽 끝까지 채운다 (종이 장부처럼, 합계 줄은 맨 아래).
// 주간결산서는 빈 줄 없이, 한 장을 넘으면 서류 전체를 줄여 A4 한 장에 맞춘다.
// 화면 용지와 인쇄의 본문 폭(180mm)이 같아서 화면에서 재면 인쇄와 같다. 월 서류는 한 장을 넘으면 그대로 둔다.
// A4 297mm - 위 15mm - 아래 17mm 여백 = 265mm 이지만, 실제 프린터(EPSON L1110)로 보내면 크롬이 프린터의 인쇄 못 하는
// 가장자리를 더 빼서 약 248mm 까지만 한 장에 든다 (PDF 로 저장은 265mm). 그보다 넉넉히 남긴다
const PAGE_MM = 238;
const SHEET_MM = 236; // 월말결산서: 통장 표가 통째로 다음 장으로 밀리므로 더 넉넉히
const mm = (n) => (n * 96) / 25.4;

function fillPage() {
  if (isYearToDate(type)) return; // 월말결산서 · 교구보고는 따로 나눈다
  // 총계정원장은 통장마다 표가 따로라, 빈 줄을 넣으면 마지막 통장 표만 길어져 이상해 보인다 → 넣지 않는다
  if (type === 'gl') return;
  const art = $('paper').querySelector('article.report');
  if (!art) return;
  measured(() => (type === 'week' ? scaleToPage(art, { shrink: true }) : fillRows(art)));
}

/** 화면 확대(휴대폰) · 인쇄에 안 나오는 버튼을 빼고 잰다 */
function measured(fn, paper = $('paper')) {
  const zoom = paper.style.zoom;
  paper.style.zoom = '';
  const arts = [...paper.querySelectorAll('article.report')];
  arts.forEach((a) => a.classList.add('measuring'));
  try { fn(); } finally {
    arts.forEach((a) => a.classList.remove('measuring'));
    paper.style.zoom = zoom;
  }
}

/**
 * 빈 줄로 채우기 (금전출납부 · 봉헌자 목록): 마지막 표에 빈 줄을 넣어 마지막 장 끝까지 (합계 줄은 맨 아래).
 * 여러 장이면 장마다 되풀이되는 머리줄과 장 끝에서 못 들어가는 한 줄만큼을 빼고 센다.
 */
function fillRows(art) {
  const table = [...art.querySelectorAll('table.r-table')].pop();
  if (!table?.tBodies[0] || !table.tHead) return;
  const cols = [...table.tHead.rows[0].cells].reduce((n, c) => n + c.colSpan, 0);
  const add = () => table.tBodies[0].insertAdjacentHTML('beforeend', `<tr class="blank">${'<td>&nbsp;</td>'.repeat(cols)}</tr>`);
  const height = () => art.getBoundingClientRect().height;
  const before = height();
  add();
  const rowH = height() - before;
  table.tBodies[0].lastElementChild.remove();
  if (rowH <= 0) return;
  const limit = mm(PAGE_MM);
  const pages = Math.max(1, Math.ceil(before / limit));
  const target = pages * limit - (pages - 1) * (table.tHead.getBoundingClientRect().height + rowH);
  const more = Math.floor((target - before) / rowH);
  for (let i = 0; i < more; i++) add();
}

/**
 * 크기로 채우기 (주간결산서 · 봉헌자 내역서): 줄 높이 · 글자 크기를 키워 한 장을 꽉 채운다 (줄 높이 12mm 까지).
 * shrink: 한 장을 조금 넘으면 85% 까지만 줄여 한 장에 (주간결산서). 더 줄여야 하면 줄이지 않고 다음 장으로
 *   — 어르신들이 결재하시는 서류라 글자가 너무 작아지지 않게. 일일결산서는 minZoom 0 (늘 한 장)
 */
const MIN_ZOOM = 0.85;
function scaleToPage(art, { shrink = false, minZoom = MIN_ZOOM } = {}) {
  const limit = mm(PAGE_MM);
  const base = 5.3; // 보통 줄 높이(mm)
  const set = (row) => {
    const k = (row - base) / (12 - base);
    art.classList.toggle('fit', row > base);
    art.style.setProperty('--fit-row', `${row}mm`);
    art.style.setProperty('--fit-font', `${(9 + 3 * k).toFixed(2)}pt`);
    art.style.setProperty('--fit-head', `${(10.5 + 3 * k).toFixed(2)}pt`);
    art.style.setProperty('--fit-gap', `${(3.5 + 6 * k).toFixed(2)}mm`);
    return art.getBoundingClientRect().height <= limit;
  };
  if (!set(base)) {
    set(base);
    // 줄이면 표가 넓어져 줄바꿈이 달라지므로, 들어갈 때까지 몇 번 다시 잰다
    for (let i = 0; shrink && i < 6 && art.getBoundingClientRect().height > limit; i++) {
      const z = Number(art.style.zoom || 1) * (limit / art.getBoundingClientRect().height) * 0.99;
      if (z < minZoom) { art.style.zoom = ''; return; }
      art.style.zoom = String(Math.floor(z * 1000) / 1000);
    }
    return;
  }
  let lo = base;
  let hi = 12;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (set(mid)) lo = mid; else hi = mid;
  }
  set(Math.floor(lo * 10) / 10);
}

// ---------------------------------------------------------------- 월말결산서 (특별회계 결산서 양식)
// 통장마다: 수입(전년도 이월금 + 내용별) → 수입계, 지출(내용별) → 지출계, 잔액.
// 내역 = 거래의 '내용' (같은 글자끼리 한 줄, 내용이 없으면 기타), 통장끼리 옮긴 돈은 '이체 받음' · '이체 보냄'. 줄은 누계가 큰 순.
// 전월누계 = 1월 1일부터 지난달 말까지, 금월액 = 이번 달, 누계 = 둘의 합.

// 인쇄할 통장: 체크한 순서대로 인쇄 (이 컴퓨터에 기억). 처음에는 모든 통장을 설정 순서대로
const PRINT_KEY = () => (type === 'diocese' ? 'bondang.dioceseSheetPick' : 'bondang.monthSheetPick'); // 서류마다 따로 기억
/** 인쇄할 통장 id (인쇄 순서) — list 는 지금 있는 통장 (설정 순서) */
function pickedIds(list) {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(PRINT_KEY())); } catch { /* 저장 불가 환경 */ }
  const ids = new Set(list.map((a) => a.id));
  return Array.isArray(saved) ? saved.filter((id) => ids.has(id)) : [...ids];
}
function setPicked(ids) {
  try { localStorage.setItem(PRINT_KEY(), JSON.stringify(ids)); } catch { /* 저장 불가 환경 */ }
}
let pickList = []; // 지금 화면의 통장 (설정 순서)

/** 통장 하나의 내역 줄: [{ name, side: 'IN'|'OUT', p: 전월누계, m: 금월액 }] (누계 큰 순) */
function sheetLines(a, monthStart) {
  const map = new Map();
  for (const t of a.rows) {
    const name = t.kind === 'TRANSFER' ? (t.direction === 'IN' ? '이체 받음' : '이체 보냄') : (t.memo ?? '').trim() || '기타';
    const k = `${t.direction}:${name}`;
    const line = map.get(k) ?? { name, side: t.direction, p: 0, m: 0, ts: [] };
    if (t.date < monthStart) line.p = sumAmounts([line.p, t.amount]);
    else { line.m = sumAmounts([line.m, t.amount]); line.ts.push(t); }
    map.set(k, line);
  }
  return [...map.values()].sort((x, y) => (y.p + y.m) - (x.p + x.m) || x.name.localeCompare(y.name, 'ko'));
}

// f: Excel 함수 틀 (excel.js paperSheet) — 금액을 고치면 합계가 따라 바뀌게
const fx = (f) => (f ? ` data-f="${f}"` : '');
const wonCell = (n, f) => (n ? `<td class="amt"${fx(f)}>${formatWon(n)}</td>` : `<td class="amt nil"${fx(f)}>·</td>`);
const ADD2 = '={c-2}+{c-1}'; // 누계 = 전월누계 + 금월액

/**
 * 월말결산서 비고에 저절로 넣는 글: 이번 달 그 줄의 입출금 — 날짜 · 봉헌자 (이체는 상대 통장).
 * 예) "11.3 홍길동, 11.10 김철수 외 2건". 같은 날 같은 사람은 한 번만. 칸에 들어가게 30자 남짓에서 끊고 "외 n건".
 */
function monthAutoNote(ts) {
  const parts = [];
  for (const t of ts) {
    const who = t.kind === 'TRANSFER' ? `${t.direction === 'OUT' ? '→' : '←'} ${t.counterpartName ?? ''}` : (t.payer ?? '').trim();
    const text = `${Number(t.date.slice(5, 7))}.${Number(t.date.slice(8, 10))}${who ? ` ${who}` : ''}`;
    if (!parts.includes(text)) parts.push(text);
  }
  let out = '';
  for (let i = 0; i < parts.length; i++) {
    const next = out ? `${out}, ${parts[i]}` : parts[i];
    const rest = parts.length - i - 1;
    if (out && next.length > 30) return `${out} 외 ${parts.length - i}건`;
    out = next;
    if (!rest) break;
  }
  return out.slice(0, 60);
}

function sheetSection(a, month, notes) {
  const monthStart = `${month}-01`;
  const lines = sheetLines(a, monthStart);
  const inc = lines.filter((x) => x.side === 'IN');
  const exp = lines.filter((x) => x.side === 'OUT');
  const tot = (xs, k) => sumAmounts(xs.map((x) => x[k]));
  const iP = sumAmounts([a.prev, tot(inc, 'p')]);
  const iM = tot(inc, 'm');
  const [eP, eM] = [tot(exp, 'p'), tot(exp, 'm')];
  if (sumAmounts([iP, iM, -eP, -eM]) !== a.end) throw new Error(`통장 ${a.name}: 결산서 합계와 잔액이 맞지 않습니다.`);
  // auto: 저절로 넣는 글 (고쳐 적고 저장하면 그 글이 남는다)
  const note = (key, auto = '') => `<td class="memo"><input class="note" data-acc="${a.id}" data-key="${esc(key)}" maxlength="60"
    data-auto="${esc(auto)}" value="${esc(notes.get(`${a.id}|${key}`) ?? auto)}" aria-label="비고"></td>`;
  const fixed = (text) => `<td class="memo fixed">${text}</td>`;
  const row = (x, first, label, n) => `<tr>${first ? `<td class="grp" rowspan="${n}">${label}</td>` : ''}
      <td class="item">${esc(x.name)}</td>${wonCell(x.p)}${wonCell(x.m)}${wonCell(sumAmounts([x.p, x.m]), ADD2)}${note(`${x.side}:${x.name}`, monthAutoNote(x.ts))}</tr>`;
  // 수입계 · 지출계: 위 내역 줄(up 줄)의 합, 잔액이 찾을 수 있게 data-k
  const sumRow = (first, label, n, title, p, m, key, up, k) => `<tr class="sum" data-k="${k}">${first ? `<td class="grp" rowspan="${n}">${label}</td>` : ''}
      <td class="item">${title}</td>${wonCell(p, up && `=SUM({up:${up}})`)}${wonCell(m, up && `=SUM({up:${up}})`)}${wonCell(sumAmounts([p, m]), ADD2)}${note(key)}</tr>`;
  return `
      <div class="ms-sec">
        <h2>&lt;${esc(a.name)}&gt;</h2>
        <table class="r-table ms-table">
          <colgroup><col style="width:13mm"><col style="width:36mm"><col><col><col><col style="width:40mm"></colgroup>
          <thead><tr><th>구분</th><th>내 역</th><th>전월누계</th><th>금월액</th><th>누 계</th><th>비 고</th></tr></thead>
          <tbody>
            <tr class="carry"><td class="grp" rowspan="${inc.length + 2}">수입</td><td class="item">전년도 이월금</td>
              ${wonCell(a.prev)}<td class="amt nil">·</td>${wonCell(a.prev, ADD2)}${fixed('전년도 12월 잔액')}</tr>
            ${inc.map((x) => row(x, false)).join('')}
            ${sumRow(false, '', 0, '수 입 계', iP, iM, 'IN_SUM', inc.length + 1, 'in')}
            ${exp.map((x, i) => row(x, i === 0, '지출', exp.length + 1)).join('')}
            ${sumRow(!exp.length, '지출', 1, '지 출 계', eP, eM, 'OUT_SUM', exp.length, 'out')}
            <tr class="bal"><td colspan="2" class="item">잔 액</td>${wonCell(sumAmounts([iP, -eP]), '={row:in}-{row:out}')}${wonCell(sumAmounts([iM, -eM]), '={row:in}-{row:out}')}
              ${wonCell(a.end, ADD2)}${fixed('차년도 이월금')}</tr>
          </tbody>
        </table>
      </div>`;
}

function renderMonthSheet() {
  const r = monthReport;
  const month = currentValue();
  const closed = r.status === 'CLOSED';
  document.title = `월말결산서 ${month} - 본당살림`;
  $('state').innerHTML = (closed
    ? '<span class="pill closed">마감 완료</span> <span class="muted">이 달까지 모든 날이 마감되었습니다.</span>'
    : `<span class="pill open">미마감 포함</span> <span class="muted">마감되지 않은 날이 있어 가결산으로 출력됩니다.
        (마지막 마감일: ${r.closedThrough ? formatKoreanDate(r.closedThrough) : '없음'})</span>`)
    + ' <span class="muted">· 노란 칸(비고)에는 이 달 입출금의 날짜 · 봉헌자가 들어가 있습니다. 고쳐 적고 [비고 저장]을 누르세요.</span>';
  const order = (a) => { const i = accountOrder.indexOf(a.id); return i < 0 ? 1e9 : i; };
  const list = [...fundAccounts(r)].sort((p, q) => order(p) - order(q));
  pickList = list;
  // 통장 고르기는 교구보고에서만. 월말결산서는 모든 통장을 설정 순서대로
  const picked = list.map((a) => a.id);
  $('warning').innerHTML = '';
  const notes = new Map(r.notes.map((n) => [`${n.accountId}|${n.key}`, n.note]));
  const shown = picked.map((id) => list.find((a) => a.id === id));
  $('paper').innerHTML = `
    <article class="report ms ${closed ? '' : 'provisional'}">
      ${closed ? '' : '<div class="watermark" aria-hidden="true">가결산</div>'}
      <div class="ms-head-block">
        ${reportHeadHtml(`
          <h1 class="one-line">특별회계 월말결산서${closed ? '' : ' <small>(가결산)</small>'}</h1>
          <table class="r-meta">
            <tr><th>성 당</th><td>${esc(r.parishName)}</td></tr>
            <tr><th>기 간</th><td>${periodText(`${month}-01`, r.to, false)}</td></tr>
          </table>`, r.approvalSteps, 'month')}
      </div>
      ${shown.map((a) => sheetSection(a, month, notes)).join('') || '<p class="empty">특별회계 통장이 없습니다</p>'}
    </article>`;
  fitMonthSheet();
}

/**
 * 장 나누기와 크기 (모든 장 같은 크기):
 * 1) 기본 크기(10pt · 줄 5.2mm)로 앞에서부터 채워 몇 장인지 정한다
 * 2) 그 장수를 넘지 않는 크기(줄 높이 12mm 까지) 가운데 첫 장 빈자리가 가장 적은 크기로 (비슷하면 큰 쪽),
 *    첫 장부터 들어갈 만큼 채운 뒤 다음 장으로 (한 통장 표는 나누지 않음)
 * 3) 한 장뿐이면 남는 자리를 표 사이 간격으로 나눠 종이 아래까지, 여러 장이면 마지막 장은 남은 표만
 * 어르신들이 결재하시는 서류라 한 장에 넣으려고 기본 크기보다 줄이지 않는다
 */
function fitMonthSheet() {
  const art = $('paper').querySelector('article.ms');
  const secs = art ? [...art.querySelectorAll('.ms-sec')] : [];
  if (!secs.length) return;
  const zoom = $('paper').style.zoom;
  $('paper').style.zoom = '';
  art.classList.add('measuring'); // 인쇄에 안 나오는 버튼은 빼고 잰다
  const limit = mm(SHEET_MM);
  const BASE = 5.2;
  const set = (row) => {
    const k = (row - BASE) / (12 - BASE); // 0 (기본) ~ 1 (가장 크게)
    art.style.setProperty('--ms-row', `${row}mm`);
    art.style.setProperty('--ms-font', `${(10 + 2.5 * k).toFixed(2)}pt`);
    art.style.setProperty('--ms-head', `${(10.5 + 3 * k).toFixed(2)}pt`);
    art.style.setProperty('--ms-gap', `${(3 + 7 * k).toFixed(2)}mm`);
  };
  /** 이 크기에서 앞에서부터 채운 장들: [[시작, 끝), ...] */
  const paginate = (row) => {
    set(row);
    const top = (el) => el.getBoundingClientRect().top;
    const head = top(secs[0]) - top(art);
    const hs = secs.map((sec, i) => (i + 1 < secs.length ? top(secs[i + 1]) : art.getBoundingClientRect().bottom) - top(sec));
    const groups = [[0, 0]];
    let used = head;
    hs.forEach((h, i) => {
      if (i && used + h > limit) { groups.push([i, i]); used = 0; }
      groups.at(-1)[1] = i + 1;
      used += h;
    });
    const used0 = hs.slice(...groups[0]).reduce((t, h) => t + h, head);
    const fitsAll = groups.every(([a, b], n) => hs.slice(a, b).reduce((t, h) => t + h, n === 0 ? head : 0) <= limit);
    return { groups, fitsAll, left: limit - used0 };
  };
  const count = paginate(BASE).groups.length;
  let lo = BASE;
  let hi = 12;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    const r = paginate(mid);
    if (r.groups.length <= count && r.fitsAll) lo = mid; else hi = mid;
  }
  // 기본 크기부터 가장 큰 크기까지 0.2mm 씩: 첫 장 빈자리가 가장 적은 크기 (10mm 안쪽 차이면 큰 크기)
  const max = Math.floor(lo * 10) / 10;
  const tries = [];
  for (let row = BASE; row <= max + 1e-9; row += 0.2) {
    const r = paginate(row);
    if (r.groups.length <= count && r.fitsAll) tries.push({ row, left: r.left });
  }
  if (!tries.length) tries.push({ row: BASE, left: 0 });
  const least = Math.min(...tries.map((t) => t.left));
  const row = Math.round(Math.max(...tries.filter((t) => t.left <= least + mm(10)).map((t) => t.row)) * 10) / 10;
  const { groups } = paginate(row);
  const headBlock = art.querySelector('.ms-head-block');
  groups.forEach(([a, b], n) => {
    const page = document.createElement('div');
    page.className = 'ms-page';
    if (n === 0) page.append(headBlock);
    secs.slice(a, b).forEach((sec) => page.append(sec));
    art.append(page);
  });
  // 한 장뿐이면 남는 자리를 표 사이 간격으로 (화면 · 인쇄 같게)
  const pages = art.querySelectorAll('.ms-page');
  if (pages.length === 1 && pages[0].getBoundingClientRect().height < limit) {
    pages[0].classList.add('spread');
    pages[0].style.minHeight = `${SHEET_MM}mm`;
  }
  art.classList.remove('measuring');
  $('paper').style.zoom = zoom;
}

// ---------------------------------------------------------------- 교구보고 (교구 특별회계 결산서 Excel 양식 그대로)
// 통장마다 정해 둔 내역 줄 (교구보고의 [내역 고치기]), 거래 내용은 비고. 비고 열쇠는 'D:' 로 월말결산서와 따로.
let openingMismatch = []; // 개시 전 누계가 초기잔액과 맞지 않는 통장 (위에 알림)

/** 개시한 해이고 전년도 이월금을 적어 두었으면 개시 전 누계를 쓴다 */
const usesOpening = (a, month) => a.carryIn != null && monthReport.startDate?.slice(0, 4) === month.slice(0, 4);

/** 거래 내용 (비고용). 내용 없는 이체는 상대 통장 */
const memoOf = (t) => (t.memo ?? '').trim()
  || (t.kind === 'TRANSFER' && t.counterpartName ? `${t.counterpartName}${t.direction === 'IN' ? '에서' : '(으)로'} 이체` : '');

/** 비고 자동 글: 내용들을 큰 금액 순으로, 60자 안에서 (넘치면 '외') */
function autoNote(memos, itemName) {
  const norm = (x) => x.replace(/\s/g, '');
  const list = [...memos].filter(([m]) => m && norm(m) !== norm(itemName)).sort((x, y) => y[1] - x[1]).map(([m]) => m);
  let out = '';
  for (const [i, m] of list.entries()) {
    const next = out ? `${out}, ${m}` : m;
    if (next.length > (i < list.length - 1 ? 57 : 60)) return out ? `${out} 외` : `${m.slice(0, 57)}…`;
    out = next;
  }
  return out;
}

/**
 * 통장 하나의 내역 줄: [{ name, side: 'IN'|'OUT', p: 전월누계, m: 금월액, auto: 비고 자동 글 }] (정한 순서)
 */
function dioLines(a, month) {
  const monthStart = `${month}-01`;
  const items = itemsOf(a);
  const opening = usesOpening(a, month);
  const lines = items.map((i) => ({ item: i, name: i.name, side: i.direction, p: opening ? i.openingAmount ?? 0 : 0, m: 0, memos: new Map() }));
  for (const t of a.rows) {
    const it = itemFor(items, t);
    let line = lines.find((x) => x.item === it);
    if (!line) { // 그 쪽(수입/지출)에 정한 줄이 없으면 '기타' 줄을 만든다
      line = lines.find((x) => !x.item.id && x.side === t.direction && x.name === '기타');
      if (!line) lines.push(line = { item: { id: null, direction: t.direction, name: '기타' }, name: '기타', side: t.direction, p: 0, m: 0, memos: new Map() });
    }
    if (t.date < monthStart) line.p = sumAmounts([line.p, t.amount]);
    else line.m = sumAmounts([line.m, t.amount]);
    const memo = memoOf(t);
    if (memo) line.memos.set(memo, sumAmounts([line.memos.get(memo) ?? 0, t.amount]));
  }
  return lines.map((x) => ({ name: x.name, side: x.side, p: x.p, m: x.m, auto: autoNote(x.memos, x.name) }));
}

// 월말결산서 금액 칸: 교구 양식(Excel 회계 서식)처럼 0 은 '-'
const dioCell = (n) => (n ? `<td class="amt">${formatWon(n)}</td>` : '<td class="amt zero">-</td>');

/** 월말결산서 제목: 교구 양식 그대로 "2026년  6월  특별회계  결산서" */
const monthTitle = (month) => `${month.slice(0, 4)}년  ${Number(month.slice(5, 7))}월  특별회계  결산서`;

/**
 * 통장 하나의 결산서 내용 (화면 · 인쇄 · Excel 이 함께 씀)
 * @returns {{ name, carry, inc, exp, iP, iM, eP, eM }} inc · exp 는 [{ name, side, p, m, key, auto }]
 */
function dioModel(a, month) {
  const lines = dioLines(a, month).map((x) => ({ ...x, key: `${x.side}:${x.name}` }));
  const carry = usesOpening(a, month) ? a.carryIn : a.prev; // 전년도 이월금
  const inc = lines.filter((x) => x.side === 'IN');
  const exp = lines.filter((x) => x.side === 'OUT');
  const tot = (xs, k) => sumAmounts(xs.map((x) => x[k]));
  const iP = sumAmounts([carry, tot(inc, 'p')]);
  const iM = tot(inc, 'm');
  const [eP, eM] = [tot(exp, 'p'), tot(exp, 'm')];
  // 개시 전 누계를 적은 통장은 적은 금액이 초기잔액과 맞지 않을 수 있다 → 결산서는 적은 대로, 위에 알림
  const off = sumAmounts([iP, iM, -eP, -eM, -a.end]);
  if (off && !usesOpening(a, month)) throw new Error(`통장 ${a.name}: 결산서 합계와 잔액이 맞지 않습니다.`);
  if (off) openingMismatch.push(`${a.name} (${off > 0 ? '+' : '−'}${formatWon(Math.abs(off))}원)`);
  return { name: a.name, id: a.id, carry, inc, exp, iP, iM, eP, eM };
}

/** 표 하나 (교구 양식: 바깥 굵은 선, 머리줄 · 수입계 · 지출계 아래 두 줄, 0 은 -) */
function dioSection(a, month, notes) {
  const s = dioModel(a, month);
  const note = (key, auto = '') => `<td class="memo"><input class="note" data-acc="${a.id}" data-key="D:${esc(key)}" maxlength="60"
    data-auto="${esc(auto)}" value="${esc(notes.get(`${a.id}|D:${key}`) ?? auto)}" aria-label="비고"></td>`;
  const fixed = (text) => `<td class="memo fixed">${text}</td>`;
  const three = (p, m) => `${dioCell(p)}${dioCell(m)}${dioCell(sumAmounts([p, m]))}`;
  const row = (x, grp = '') => `<tr>${grp}<td class="item">${esc(x.name)}</td>${three(x.p, x.m)}${note(x.key, x.auto)}</tr>`;
  const expGrp = `<td class="grp" rowspan="${s.exp.length + 1}">지출</td>`;
  return `
      <div class="dio-sec">
        <h2>&lt;${esc(s.name)}&gt; <button type="button" class="secondary small no-print items-edit" data-items-edit="${a.id}">내역 고치기</button></h2>
        <table class="dio-table">
          <colgroup><col style="width:9.2%"><col style="width:19.1%"><col style="width:16.6%"><col style="width:16.6%"><col style="width:16.6%"><col></colgroup>
          <thead><tr><th>구분</th><th>내 역</th><th>전월누계</th><th>금 월 액</th><th>누 계</th><th>비 고</th></tr></thead>
          <tbody>
            <tr><td class="grp" rowspan="${s.inc.length + 2}">수입</td><td class="item">전년도 이월금</td>${three(s.carry, 0)}${fixed('전년도 12월 잔액')}</tr>
            ${s.inc.map((x) => row(x)).join('')}
            <tr class="sum"><td class="item">수 입 계</td>${three(s.iP, s.iM)}${note('IN_SUM')}</tr>
            ${s.exp.map((x, i) => row(x, i === 0 ? expGrp : '')).join('')}
            <tr class="sum">${s.exp.length ? '' : expGrp}<td class="item">지 출 계</td>${three(s.eP, s.eM)}${note('OUT_SUM')}</tr>
            <tr class="bal"><td colspan="2" class="item">잔 액</td>${three(sumAmounts([s.iP, -s.eP]), sumAmounts([s.iM, -s.eM]))}${fixed('차년도 이월금')}</tr>
          </tbody>
        </table>
      </div>`;
}

function renderDiocese() {
  const r = monthReport;
  const month = currentValue();
  const closed = r.status === 'CLOSED';
  document.title = `교구보고 ${month} - 본당살림`;
  $('state').innerHTML = (closed
    ? '<span class="pill closed">마감 완료</span> <span class="muted">이 달까지 모든 날이 마감되었습니다.</span>'
    : `<span class="pill open">미마감 포함</span> <span class="muted">마감되지 않은 날이 있어 가결산으로 출력됩니다.
        (마지막 마감일: ${r.closedThrough ? formatKoreanDate(r.closedThrough) : '없음'})</span>`)
    + ' <span class="muted">· 노란 칸(비고)에는 거래 내용이 들어가 있습니다. 고쳐 적고 [비고 저장]을 누르세요.</span>';
  const order = (a) => { const i = accountOrder.indexOf(a.id); return i < 0 ? 1e9 : i; };
  const list = [...fundAccounts(r)].sort((p, q) => order(p) - order(q));
  pickList = list;
  const picked = pickedIds(list);
  const no = (id) => picked.indexOf(id) + 1; // 몇 번째로 인쇄되는지
  $('warning').innerHTML = `<div class="ms-pick">인쇄할 통장:
    ${list.map((a) => `<label><input type="checkbox" data-pick="${a.id}" ${no(a.id) ? 'checked' : ''}> ${esc(a.name)}<span class="pick-no${no(a.id) ? '' : ' off'}">${no(a.id) || ''}</span></label>`).join('')}
    ${picked.length === list.length
      ? '<button type="button" class="secondary small" data-pick-all="0">모두 해제</button>'
      : '<button type="button" class="secondary small" data-pick-all="1">모두 체크</button>'}
    <span class="muted">· 체크한 순서대로 인쇄됩니다 (번호)</span></div>`;
  const notes = new Map(r.notes.map((n) => [`${n.accountId}|${n.key}`, n.note]));
  const shown = picked.map((id) => list.find((a) => a.id === id));
  openingMismatch = [];
  // 머리: 가운데 제목 한 줄, 그 아래 오른쪽에 결재란 (교구 양식 그대로 — 성당 · 기간 줄 없음)
  $('paper').innerHTML = `
    <article class="report dio ${closed ? '' : 'provisional'}">
      ${closed ? '' : '<div class="watermark" aria-hidden="true">가결산</div>'}
      <div class="ms-head-block">
        ${reportHeadHtml(`<h1 class="dio-title">${esc(monthTitle(month))}${closed ? '' : ' <small>(가결산)</small>'}</h1>`, r.approvalSteps, 'month')}
      </div>
      ${shown.map((a) => dioSection(a, month, notes)).join('') || '<p class="empty">인쇄할 통장을 고르세요</p>'}
    </article>`;
  if (openingMismatch.length) {
    $('warning').insertAdjacentHTML('beforeend', `<p class="error">⚠ 전년도 이월금 + 개시 전 수입 누계 − 개시 전 지출 누계가 초기잔액과 맞지 않습니다:
      ${esc(openingMismatch.join(', '))}. 통장 이름 옆 [내역 고치기]에서 금액을 확인하세요.</p>`);
  }
  fitDiocese();
}

/**
 * 월말결산서 Excel: 교구 양식 파일과 같은 모양 (칸 너비 · 줄 높이 · 함초롬바탕 · 선 · 0 은 - · 합계는 함수).
 * 비고는 화면에 적힌 글 그대로. 결재란은 제목 아래 오른쪽 칸들에.
 */
function dioceseXlsx() {
  const month = currentValue();
  const r = monthReport;
  const notes = new Map([...$('paper').querySelectorAll('input.note')].map((i) => [`${i.dataset.acc}|${i.dataset.key}`, i.value.trim()]));
  const list = pickedIds(pickList).map((id) => pickList.find((a) => a.id === id));
  openingMismatch = [];
  const FONT = '함초롬바탕';
  const rows = [];
  const merges = [];
  const heights = {};
  const put = (rr, c, cell) => { (rows[rr] ??= [])[c] = cell; };
  const st = (o) => ({ font: FONT, size: 11, ...o });
  // 제목 (A1:F1)
  put(0, 0, { v: monthTitle(month), st: st({ size: 16, h: 'center' }) });
  merges.push('A1:F1');
  heights[0] = 21.75;
  heights[1] = 8.25;
  // 결재란: C2:F3 (위 직함 · 아래 서명), 맨 왼쪽 B 는 '결 재'
  const titles = r.approvalSteps.slice(0, 5);
  if (titles.length) {
    const first = 6 - titles.length; // 마지막 칸이 F
    const box = st({ size: 9, h: 'center', borders: { l: 'thin', r: 'thin', t: 'thin', b: 'thin' } });
    put(2, first - 1, { v: '결 재', st: { ...box, size: 10, wrap: true } });
    put(3, first - 1, { v: null, st: box });
    merges.push(`${String.fromCharCode(64 + first)}3:${String.fromCharCode(64 + first)}4`);
    titles.forEach((t, k) => {
      put(2, first + k, { v: t, st: box });
      put(3, first + k, { v: null, st: box });
    });
    heights[2] = 15;
    heights[3] = 40;
  }
  heights[4] = 4.5;
  let at = 5; // 다음에 쓸 줄 (0부터)
  const B = (l, rr, t, b) => ({ l, r: rr, t, b });
  for (const a of list) {
    const s = dioModel(a, month);
    // 소제목 <통장> (아래 굵은 선 = 표 윗선)
    for (let c = 0; c < 6; c++) put(at, c, { v: c ? null : `<${s.name}>`, st: st({ borders: { b: 'medium' } }) });
    merges.push(`A${at + 1}:F${at + 1}`);
    heights[at] = 16.5;
    at++;
    // 머리줄
    ['구분', '내   역', '전월누계', '금 월 액', '누    계', '비    고'].forEach((v, c) => put(at, c, {
      v, st: st({ h: 'center', borders: B(c === 0 ? 'medium' : 'thin', c === 5 ? 'medium' : 'thin', 'medium', 'double') }),
    }));
    heights[at] = 18;
    at++;
    const body = [];
    // 한 줄: kind = 'item' | 'sum' | 'bal' (sum · bal 아래 선이 다름), cells = [구분(또는 null), 내역, p, m, 누계함수?, 비고]
    const line = (label, p, m, memo, kind, f) => body.push({ label, p, m, memo, kind, f });
    line('전년도 이월금', s.carry, 0, '전년도 12월 잔액', 'item');
    s.inc.forEach((x) => line(x.name, x.p, x.m, notes.get(`${a.id}|D:${x.key}`) ?? x.auto, 'item'));
    line('수 입 계', s.iP, s.iM, notes.get(`${a.id}|D:IN_SUM`) ?? '', 'sum', 'in');
    const expStart = body.length;
    s.exp.forEach((x) => line(x.name, x.p, x.m, notes.get(`${a.id}|D:${x.key}`) ?? x.auto, 'item'));
    line('지 출 계', s.eP, s.eM, notes.get(`${a.id}|D:OUT_SUM`) ?? '', 'sum', 'out');
    line('잔        액', sumAmounts([s.iP, -s.eP]), sumAmounts([s.iM, -s.eM]), '차년도 이월금', 'bal', 'bal');
    const top = at + 1; // Excel 줄 번호 (1부터) — 표 본문 첫 줄
    const rowNo = (i) => top + i;
    const inSum = rowNo(expStart - 1);
    const outSum = rowNo(body.length - 2);
    body.forEach((x, i) => {
      const rr = at + i;
      const prevSum = i > 0 && body[i - 1].kind === 'sum';
      const t = prevSum || i === 0 ? 'double' : 'thin'; // 머리줄 · 합계줄 아래는 두 줄
      const b = x.kind === 'sum' ? 'double' : x.kind === 'bal' ? 'medium' : 'thin';
      const grpBorders = B('medium', 'thin', t, b);
      const cellSt = (c, extra = {}) => st({ borders: B(c === 0 ? 'medium' : 'thin', c === 5 ? 'medium' : 'thin', t, b), ...extra });
      // 구분 칸 (수입 · 지출 · 잔액)
      if (x.kind === 'bal') {
        put(rr, 0, { v: x.label, st: cellSt(0, { h: 'center' }) });
        put(rr, 1, { v: null, st: cellSt(1) });
        merges.push(`A${rr + 1}:B${rr + 1}`);
      } else {
        const label = i === 0 ? '수입' : i === expStart ? '지출' : null;
        put(rr, 0, { v: label, st: st({ h: 'center', borders: grpBorders }) });
        put(rr, 1, { v: x.label, st: cellSt(1, { h: 'center' }) });
      }
      const num = (c, v, f) => put(rr, c, { v, f, st: cellSt(c, { acct: true }) });
      const col = (c) => 'ABCDEF'[c];
      const sumF = (c) => (x.f === 'in' ? `SUM(${col(c)}${top}:${col(c)}${rowNo(i - 1)})`
        : x.f === 'out' ? `SUM(${col(c)}${rowNo(expStart)}:${col(c)}${rowNo(i - 1)})`
          : x.f === 'bal' ? `${col(c)}${inSum}-${col(c)}${outSum}` : undefined);
      num(2, x.p, sumF(2));
      num(3, x.m, sumF(3));
      num(4, sumAmounts([x.p, x.m]), `C${rr + 1}+D${rr + 1}`);
      put(rr, 5, { v: x.memo || null, st: cellSt(5, { size: x.memo && x.memo.length > 14 ? 9 : 11, shrink: true }) });
      heights[rr] = x.kind === 'item' ? 15.75 : 16.5;
    });
    // 구분 칸 합치기: 수입(이월금 ~ 수입계), 지출(첫 지출 ~ 지출계)
    merges.push(`A${top}:A${inSum}`, `A${rowNo(expStart)}:A${outSum}`);
    at += body.length;
    heights[at] = 3; // 표 사이
    at++;
  }
  for (let i = 0; i < at; i++) rows[i] ??= [];
  return {
    name: '특별회계 결산서',
    rows,
    widths: [6.66, 14.78, 12.66, 12.78, 12.78, 17],
    merges,
    heights,
    page: { fitWidth: true, center: false, margins: { top: 0.4, bottom: 0.4, left: 0.35, right: 0.35 } },
  };
}

/**
 * 장 나누기: 교구 양식 크기(11pt · 줄 5.6mm)로 앞에서부터 한 장에 들어가는 만큼 통장 표를 담는다.
 * 양식 파일은 위아래 여백이 2mm 라 한 장에 들어가지만 실제 프린터는 그만큼 못 찍으므로,
 * 조금 줄여서(줄 4.2mm · 9.5pt 까지) 장 수가 줄면 그 크기로 한다. 한 통장의 표는 나누지 않는다. 머리는 첫 장에만.
 */
function fitDiocese() {
  const art = $('paper').querySelector('article.dio');
  const secs = art ? [...art.querySelectorAll('.dio-sec')] : [];
  if (!secs.length) return;
  const zoom = $('paper').style.zoom;
  $('paper').style.zoom = '';
  art.classList.add('measuring'); // 인쇄에 안 나오는 버튼은 빼고 잰다
  const limit = mm(SHEET_MM);
  const top = (el) => el.getBoundingClientRect().top;
  const set = (row) => {
    const k = (5.6 - row) / 1.4; // 0 (양식 크기) ~ 1 (가장 작게: 줄 4.2mm · 9.5pt)
    art.style.setProperty('--ms-row', `${row.toFixed(1)}mm`);
    art.style.setProperty('--ms-font', `${(11 - 1.5 * k).toFixed(2)}pt`);
    art.style.setProperty('--ms-gap', `${(2.5 - 1.3 * k).toFixed(2)}mm`);
  };
  const paginate = (row) => {
    set(row);
    const head = top(secs[0]) - top(art);
    const hs = secs.map((sec, i) => (i + 1 < secs.length ? top(secs[i + 1]) : art.getBoundingClientRect().bottom) - top(sec));
    const groups = [[0, 0]];
    let used = head;
    hs.forEach((h, i) => {
      if (i && used + h > limit) { groups.push([i, i]); used = 0; }
      groups.at(-1)[1] = i + 1;
      used += h;
    });
    return groups;
  };
  let row = 5.6;
  let groups = paginate(row);
  for (let r = 5.4; r >= 4.2 - 1e-9 && groups.length > 1; r -= 0.2) {
    const g = paginate(r);
    if (g.length < groups.length) { row = r; groups = g; }
  }
  groups = paginate(row);
  const headBlock = art.querySelector('.ms-head-block');
  groups.forEach(([from, to], n) => {
    const page = document.createElement('div');
    page.className = 'ms-page';
    if (n === 0) page.append(headBlock);
    secs.slice(from, to).forEach((sec) => page.append(sec));
    art.append(page);
  });
  art.classList.remove('measuring');
  $('paper').style.zoom = zoom;
}

/** 비고 저장 (그 달 비고를 통째로) */
async function saveNotes() {
  const month = currentValue();
  const inputs = [...$('paper').querySelectorAll('input.note')];
  // 화면에 없는(인쇄하지 않는) 통장의 비고는 그대로 둔다
  const shownIds = new Set(inputs.map((i) => Number(i.dataset.acc)));
  // 교구보고 비고는 'D:' 로 시작 — 지금 보는 서류의 비고만 바꾸고 다른 서류 비고는 그대로 둔다
  const mine = (key) => (type === 'diocese') === key.startsWith('D:');
  const kept = monthReport.notes.filter((n) => !(shownIds.has(n.accountId) && mine(n.key)));
  // 저절로 들어간 글 그대로면 저장하지 않는다 (거래가 늘면 따라 바뀌게)
  const notes = [...kept, ...inputs.filter((i) => i.value.trim() !== (i.dataset.auto ?? '').trim())
    .map((i) => ({ accountId: Number(i.dataset.acc), key: i.dataset.key, note: i.value.trim() }))
    .filter((n) => n.note)];
  await api('/api/reports/month-notes', { method: 'PUT', body: { month, notes } });
  monthReport.notes = notes;
  notesDirty = false;
  $('save-notes').classList.add('secondary');
  toast('비고를 저장했습니다.');
}

const WEEKDAY = ['주일', '월', '화', '수', '목', '금', '토'];
const dayName = (d) => WEEKDAY[new Date(`${d}T00:00:00Z`).getUTCDay()];

/** 기간: 2026년 10월 1일 ~ 10월 31일, 주간은 2026년 10월 12일(주일) ~ 10월 18일(토) */
function periodText(from, to, week) {
  const [y, m, d] = from.split('-').map(Number);
  const [y2, m2, d2] = to.split('-').map(Number);
  const tail = (x) => (week ? `(${dayName(x)})` : '');
  const toMonth = week && y2 === y && m2 === m ? '' : `${m2}월 `; // 주간: 같은 달이면 10월 11일(주일) ~ 17일(토)
  return `${y}년 ${m}월 ${d}일${tail(from)} ~ ${y2 !== y ? `${y2}년 ` : ''}${toMonth}${d2}일${tail(to)}`;
}

/** 주간결산서 위쪽 표: 통장별 전주이월 · 수입 · 지출 · (이체) · 잔액 */
const SUM = '=SUM({body})';
const BAL = '={r-1}+{c-2}-{c-1}'; // 잔액 = 윗줄 잔액 + 수입 − 지출
function monthTable(r, carry = '전월이월', endLabel = '잔액') {
  const list = fundAccounts(r);
  const SUM = list.length ? '=SUM({body})' : '';
  const hasTransfer = list.some((a) => a.transferIn || a.transferOut);
  const t = Object.fromEntries(['prev', 'income', 'expense', 'end'].map((k) => [k, sumBy(list, k)]));
  const xfer = (a) => a.transferIn - a.transferOut;
  return `
      <table class="r-table">
        <thead><tr><th>통장</th><th>${carry}</th><th>수입</th><th>지출</th>${hasTransfer ? '<th>이체</th>' : ''}<th>${endLabel}</th></tr></thead>
        <tbody>${list.map((a, i) => `
          <tr${a.dividerAfter && i < list.length - 1 ? ' class="divider"' : ''}><td>${esc(a.name)}</td><td class="amt">${formatWon(a.prev)}</td>${wonCell(a.income)}
            ${wonCell(a.expense)}${hasTransfer ? (xfer(a) ? `<td class="amt">${xfer(a) > 0 ? '+' : ''}${formatWon(xfer(a))}</td>` : wonCell(0)) : ''}
            <td class="amt strong"${fx(hasTransfer ? '={c-4}+{c-3}-{c-2}+{c-1}' : '={c-3}+{c-2}-{c-1}')}>${formatWon(a.end)}</td></tr>`).join('')
          || `<tr><td colspan="${hasTransfer ? 6 : 5}" class="empty">등록된 통장이 없습니다</td></tr>`}
        </tbody>
        <tfoot><tr><td>합 계</td><td class="amt"${fx(SUM)}>${formatWon(t.prev)}</td><td class="amt"${fx(SUM)}>${formatWon(t.income)}</td>
          <td class="amt"${fx(SUM)}>${formatWon(t.expense)}</td>${hasTransfer ? `<td class="amt"${fx(SUM)}>${formatWon(sumBy(list, 'transferIn') - sumBy(list, 'transferOut'))}</td>` : ''}
          <td class="amt"${fx(SUM)}>${formatWon(t.end)}</td></tr></tfoot>
      </table>
      ${hasTransfer ? '<p class="r-note">※ 이체는 통장끼리 옮긴 돈입니다 (+ 받음, − 보냄). 수입 · 지출에 넣지 않습니다.</p>' : ''}`;
}

/**
 * 금전출납부 한 줄씩: 모든 통장의 거래를 날짜순으로, 잔액은 특별회계 전체 잔액.
 * 특별회계 통장끼리의 이체는 한 줄(보낸 쪽)로만, 전체 잔액은 그대로.
 */
function cashbookRows(r) {
  const list = fundAccounts(r);
  const names = new Set(list.map((a) => a.name));
  const rows = list.flatMap((a) => a.rows.map((t) => ({ ...t, accountName: a.name })))
    .filter((t) => !(t.kind === 'TRANSFER' && t.direction === 'IN' && names.has(t.counterpartName)))
    .sort((p, q) => (p.date === q.date ? p.id - q.id : p.date < q.date ? -1 : 1));
  let balance = sumBy(list, 'prev');
  return rows.map((t) => {
    const inner = t.kind === 'TRANSFER' && names.has(t.counterpartName);
    if (!inner) balance = sumAmounts([balance, t.direction === 'IN' ? t.amount : -t.amount]);
    return { ...t, inner, total: balance };
  });
}

function cashbookTable(r, label = { carry: '전월이월', foot: '월 계', none: '이 달에' }) {
  const list = fundAccounts(r);
  const rows = cashbookRows(r);
  const prev = sumBy(list, 'prev');
  const end = sumBy(list, 'end');
  const what = (t) => {
    if (t.inner) return `이체: ${esc(t.accountName)} → ${esc(t.counterpartName)} ${formatWon(t.amount)}원${t.memo ? ` · ${esc(t.memo)}` : ''}`;
    if (t.kind === 'TRANSFER') return `이체 ${t.direction === 'OUT' ? '→' : '←'} ${esc(t.counterpartName ?? '')}${t.memo ? ` · ${esc(t.memo)}` : ''}`;
    return esc(t.memo ?? '');
  };
  const inSum = sumAmounts(rows.filter((t) => !t.inner && t.direction === 'IN').map((t) => t.amount));
  const outSum = sumAmounts(rows.filter((t) => !t.inner && t.direction === 'OUT').map((t) => t.amount));
  // 일일결산서는 모든 줄이 같은 날이라 날짜 칸을 뺀다
  const dateCell = (d) => (label.noDate ? '' : `<td>${md(d)}</td>`);
  const n = label.noDate ? 6 : 7;
  return `
      <table class="r-table fixed">
        <colgroup>${label.noDate ? '' : '<col style="width:13mm">'}<col style="width:32mm"><col><col style="width:${label.noDate ? 38 : 22}mm">
          <col style="width:22mm"><col style="width:22mm"><col style="width:25mm"></colgroup>
        <thead><tr>${label.noDate ? '' : '<th>날짜</th>'}<th>통장</th><th>내용</th><th>봉헌자</th><th>수입</th><th>지출</th><th>잔액</th></tr></thead>
        <tbody>
          <tr class="carry">${dateCell(r.from)}<td></td><td>${label.carry}</td><td></td><td></td><td></td><td class="amt">${formatWon(prev)}</td></tr>
          ${rows.map((t) => `<tr>${dateCell(t.date)}<td>${esc(t.accountName)}</td><td class="${t.kind === 'TRANSFER' ? 'xfer' : ''}">${what(t)}</td>
            <td${label.noDate ? ' class="one-line-cell"' : ''}>${esc(t.payer ?? '')}</td>
            <td class="amt">${!t.inner && t.direction === 'IN' ? formatWon(t.amount) : ''}</td>
            <td class="amt">${!t.inner && t.direction === 'OUT' ? formatWon(t.amount) : ''}</td>
            <td class="amt"${fx(BAL)}>${formatWon(t.total)}</td></tr>`).join('')}
          ${rows.length ? '' : `<tr><td colspan="${n}" class="empty">${label.none} 거래가 없습니다</td></tr>`}
        </tbody>
        <tfoot><tr><td colspan="${n - 3}">${label.foot} (${rows.length}건)</td><td class="amt"${fx(SUM)}>${formatWon(inSum)}</td>
          <td class="amt"${fx(SUM)}>${formatWon(outSum)}</td><td class="amt"${fx(rows.length && '={r-1}')}>${formatWon(end)}</td></tr></tfoot>
      </table>`;
}

/** 총계정원장: 통장마다 한 덩어리 (전월이월 → 거래 · 잔액 → 월계), 한 서류로 묶음 */
function ledgerSections(r) {
  return fundAccounts(r).map((a, i) => `
      <h2>${i + 1}. ${esc(a.name)}</h2>
      <table class="r-table fixed">
        <colgroup><col style="width:13mm"><col><col style="width:24mm"><col style="width:24mm"><col style="width:24mm"><col style="width:26mm"></colgroup>
        <thead><tr><th>날짜</th><th>내용</th><th>봉헌자</th><th>수입</th><th>지출</th><th>잔액</th></tr></thead>
        <tbody>
          <tr class="carry"><td>${md(r.from)}</td><td>전월이월</td><td></td><td></td><td></td><td class="amt">${formatWon(a.prev)}</td></tr>
          ${a.rows.map((t) => `<tr><td>${md(t.date)}</td>
            <td class="${t.kind === 'TRANSFER' ? 'xfer' : ''}">${t.kind === 'TRANSFER' ? `이체 ${t.direction === 'OUT' ? '→' : '←'} ${esc(t.counterpartName ?? '')}${t.memo ? ' · ' : ''}` : ''}${esc(t.memo ?? '')}</td>
            <td>${esc(t.payer ?? '')}</td>
            <td class="amt">${t.direction === 'IN' ? formatWon(t.amount) : ''}</td>
            <td class="amt">${t.direction === 'OUT' ? formatWon(t.amount) : ''}</td>
            <td class="amt"${fx(BAL)}>${formatWon(t.balance)}</td></tr>`).join('')}
        </tbody>
        <tfoot><tr><td colspan="3">월 계 (${a.rows.length}건)</td><td class="amt"${fx(SUM)}>${formatWon(a.in)}</td>
          <td class="amt"${fx(SUM)}>${formatWon(a.out)}</td><td class="amt"${fx(a.rows.length && '={r-1}')}>${formatWon(a.end)}</td></tr></tfoot>
      </table>`).join('') || '<p class="empty">등록된 통장이 없습니다</p>';
}

// ---------------------------------------------------------------- 봉헌자 조회 (특별회계 수입의 봉헌자별)

let donorsReport = null;
let donorsView = 'list'; // 'list' 사람별 목록 · 'all' 전체 내역서 · 그 밖은 봉헌자 이름 (그 사람 내역서)
const dotDate = (d) => `${d.slice(0, 4)}. ${Number(d.slice(5, 7))}. ${Number(d.slice(8, 10))}.`;

function donorHead(r, title, payer) {
  return reportHeadHtml(`
          <h1>${title}</h1>
          <table class="r-meta">
            <tr><th>성 당</th><td>${esc(r.parishName)}</td></tr>
            <tr><th>기 간</th><td>${formatKoreanDate(r.from)} ~ ${formatKoreanDate(r.to)} <span class="range">(특별회계)</span></td></tr>
            ${payer == null ? '' : `<tr><th>봉헌자</th><td><b>${esc(payer)}</b></td></tr>`}
          </table>`, r.approvalSteps, 'donors');
}

/** 한 사람 내역서: 날짜 · 통장 · 내용 · 금액, 통장별 합계와 합계 (주민등록번호 칸 없음) */
function donorSheet(r, p) {
  return `
    <article class="report donor-sheet">
      ${donorHead(r, '봉 헌 내 역', p.payer)}
      <h2>1. 봉헌 내역</h2>
      <table class="r-table fixed">
        <colgroup><col style="width:10mm"><col style="width:32mm"><col style="width:42mm"><col><col style="width:32mm"></colgroup>
        <thead><tr><th class="no">No</th><th>날짜</th><th>통장</th><th>내용</th><th>금액</th></tr></thead>
        <tbody>${p.rows.map((x, i) => `
          <tr><td class="no">${i + 1}</td><td>${dotDate(x.date)}</td><td>${esc(x.subjectName)}</td><td>${esc(x.memo ?? '')}</td>
            <td class="amt">${formatWon(x.amount)}</td></tr>`).join('')}</tbody>
      </table>
      <h2>2. 통장별 합계</h2>
      <table class="r-table fixed">
        <colgroup><col><col style="width:30mm"><col style="width:40mm"></colgroup>
        <thead><tr><th>통장</th><th>건수</th><th>금액</th></tr></thead>
        <tbody>${p.bySubject.map((s) => `<tr><td>${esc(s.name)}</td><td class="amt">${s.count}</td><td class="amt">${formatWon(s.total)}</td></tr>`).join('')}</tbody>
        <tfoot><tr><td>합 계</td><td class="amt"${fx(SUM)}>${p.count}</td><td class="amt"${fx(SUM)}>${formatWon(p.total)}</td></tr></tfoot>
      </table>
    </article>`;
}

function renderDonors() {
  const r = donorsReport;
  const closed = r.status === 'CLOSED';
  document.title = `봉헌자 조회 ${r.year} - 본당살림`;
  $('state').innerHTML = (closed ? '<span class="pill closed">마감 완료</span>' : '<span class="pill open">미마감 포함</span>')
    + ' <span class="muted">이름을 치면 그 사람만 남습니다. [내역서]를 누르면 한 해 봉헌 내역이 나옵니다.</span>';
  $('warning').innerHTML = '';
  if (donorsView !== 'list') {
    const list = donorsView === 'all' ? r.people : r.people.filter((p) => p.payer === donorsView);
    $('paper').innerHTML = `
      <p class="no-print donor-back"><button type="button" class="secondary small" data-donor-view="list">← 봉헌자 목록</button>
        ${donorsView === 'all' ? `<span class="muted">${list.length}명 · 인쇄하면 한 사람에 한 장씩 나옵니다</span>` : ''}</p>
      ${list.map((p) => donorSheet(r, p)).join('') || '<p class="muted">내역이 없습니다.</p>'}`;
    measured(() => $('paper').querySelectorAll('article.donor-sheet').forEach((a) => scaleToPage(a)));
    return;
  }
  $('paper').innerHTML = `
    <article class="report">
      ${donorHead(r, '봉헌자별 현황', null)}
      <p class="no-print donor-tools">
        <input type="search" id="donor-find" placeholder="봉헌자 이름" aria-label="봉헌자 이름" value="${esc(donorQuery)}">
        <button type="button" class="secondary" data-donor-view="all" ${r.people.length ? '' : 'disabled'}>전체 내역서 (한 사람 한 장)</button>
      </p>
      <table class="r-table fixed donor-list">
        <colgroup><col style="width:10mm"><col><col style="width:22mm"><col style="width:36mm"><col class="no-print" style="width:58mm"></colgroup>
        <thead><tr><th class="no">No</th><th>봉헌자</th><th>건수</th><th>합계</th><th class="no-print"></th></tr></thead>
        <tbody>${r.people.map((p, i) => `
          <tr data-name="${esc(p.payer)}"><td class="no">${i + 1}</td><td>${esc(p.payer)}</td><td class="amt">${p.count}</td><td class="amt">${formatWon(p.total)}</td>
            <td class="no-print"><button type="button" class="secondary small" data-donor-view="${esc(p.payer)}">내역서</button>
              ${p.similar.length ? `<span class="similar">비슷한 이름: ${p.similar.map(esc).join(', ')}</span>` : ''}</td></tr>`).join('')
          || '<tr><td colspan="5" class="empty">봉헌자를 적은 수입이 없습니다</td></tr>'}</tbody>
        <tfoot><tr><td colspan="2">합 계 (${r.people.length}명)</td><td class="amt"${fx(r.people.length && SUM)}>${r.people.reduce((n, p) => n + p.count, 0)}</td><td class="amt"${fx(r.people.length && SUM)}>${formatWon(r.total)}</td><td class="no-print"></td></tr></tfoot>
      </table>
    </article>`;
  filterDonors();
  measured(() => fillRows($('paper').querySelector('article.report')));
  const find = $('donor-find');
  find.focus();
  find.setSelectionRange(find.value.length, find.value.length);
}

let donorQuery = '';
function filterDonors() {
  for (const tr of $('paper').querySelectorAll('.donor-list tbody tr[data-name]')) {
    tr.hidden = Boolean(donorQuery) && !tr.dataset.name.includes(donorQuery);
  }
}

/** 봉헌자 Excel: 사람별 합계 시트 + 모든 봉헌 내역 시트 (금액은 숫자) */
function donorsSheets() {
  const r = donorsReport;
  const b = (v) => ({ v, bold: true });
  const meta = [[b(`봉헌자별 내역 ${r.year}년 (특별회계)`)], ['성당', r.parishName], []];
  return [
    { name: '사람별 합계', widths: [6, 24, 8, 16],
      rows: [...meta, ['No', '봉헌자', '건수', '합계'].map(b), ...r.people.map((p, i) => [i + 1, p.payer, p.count, p.total]),
        [b('합계'), null, b(r.people.reduce((n, p) => n + p.count, 0)), b(r.total)]] },
    { name: '봉헌 내역', widths: [24, 12, 22, 24, 14],
      rows: [...meta, ['봉헌자', '날짜', '통장', '내용', '금액'].map(b),
        ...r.people.flatMap((p) => [...p.rows.map((x) => [p.payer, x.date, x.subjectName, x.memo ?? '', x.amount]),
          [b(`${p.payer} 합계`), null, null, null, b(p.total)]])] },
  ];
}

$('paper').addEventListener('click', (e) => {
  const b = e.target.closest('[data-donor-view]');
  if (!b || type !== 'donors') return;
  donorsView = b.dataset.donorView;
  renderDonors();
  window.scrollTo(0, 0);
});
$('paper').addEventListener('input', (e) => {
  if (e.target.id !== 'donor-find') return;
  donorQuery = e.target.value.trim();
  filterDonors();
});
// 이름을 치고 Enter: 한 사람만 남았으면 그 사람 내역서를 바로 연다
$('paper').addEventListener('keydown', (e) => {
  if (e.target.id !== 'donor-find' || e.key !== 'Enter' || e.isComposing) return;
  const shown = [...$('paper').querySelectorAll('.donor-list tbody tr[data-name]')].filter((tr) => !tr.hidden);
  if (shown.length === 1) {
    donorsView = shown[0].dataset.name;
    renderDonors();
  }
});

// ---------------------------------------------------------------- 이벤트

const run = (p) => p.catch((err) => toast(err.message, 'error'));
const PATTERN = { day: /^\d{4}-\d{2}-\d{2}$/, week: /^\d{4}-\d{2}-\d{2}$/, month: /^\d{4}-\d{2}$/, year: /^\d{4}$/ };
const valid = (v) => PATTERN[unitOf(type)].test(v ?? '');
// 주는 아무 날을 골라도 그 주 주일로
const go = (v) => { if (valid(v)) run(load(type, unitOf(type) === 'week' ? sundayOf(v) : v)); };

$('report-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-type]');
  if (!b || b.dataset.type === type) return;
  const next = b.dataset.type;
  // 단위가 바뀌면 이번 주 · 이번 달 · 올해로, 같은 단위(월 서류끼리)면 보던 달 그대로
  const same = unitOf(next) === unitOf(type);
  const value = same ? currentValue() : { day: todayKST(), week: sundayOf(todayKST()), month: todayKST().slice(0, 7), year: todayKST().slice(0, 4) }[unitOf(next)];
  autoDay = next === 'daily';
  run(load(next, value));
});
for (const id of ['day', 'week', 'month', 'year']) $(id).addEventListener('change', () => go(currentValue()));
$('prev').addEventListener('click', () => go(shift(-1)));
$('next').addEventListener('click', () => go(shift(1)));
$('now').addEventListener('click', () => go(nowValue()));
// 월말결산서: 저장하지 않은 비고가 있으면 저장하고 인쇄
$('print').addEventListener('click', () => run((async () => {
  if (isYearToDate(type) && notesDirty) await saveNotes();
  window.print();
})()));
$('save-notes').addEventListener('click', () => run(saveNotes()));
// 교구보고: 통장마다 내역 줄 · 전년도 이월금 · 개시 전 누계 고치기 (창). 저장하면 다시 불러온다 (적던 비고는 먼저 저장)
$('paper').addEventListener('click', (e) => {
  const b = e.target.closest('[data-items-edit]');
  if (!b) return;
  run((async () => {
    if (notesDirty) await saveNotes();
    if (!await editAccountItems(Number(b.dataset.itemsEdit))) return;
    monthReport = null;
    await load(type, currentValue());
  })());
});
$('paper').addEventListener('input', (e) => {
  if (!e.target.classList.contains('note')) return;
  notesDirty = true;
  $('save-notes').classList.remove('secondary');
});
// 인쇄할 통장 고르기: 체크하면 맨 뒤에 붙고, 풀면 빠진다 (이 컴퓨터에 기억). 적던 비고는 화면에 남긴다
function repick(change) {
  const keep = new Map([...$('paper').querySelectorAll('input.note')].map((i) => [`${i.dataset.acc}|${i.dataset.key}`, i.value]));
  setPicked(change(pickedIds(pickList)));
  render();
  for (const i of $('paper').querySelectorAll('input.note')) {
    const v = keep.get(`${i.dataset.acc}|${i.dataset.key}`);
    if (v != null) i.value = v;
  }
}
$('warning').addEventListener('change', (e) => {
  const c = e.target.closest('[data-pick]');
  if (!c) return;
  const id = Number(c.dataset.pick);
  repick((ids) => (c.checked ? [...ids.filter((x) => x !== id), id] : ids.filter((x) => x !== id)));
});
// 버튼 하나: 모두 체크되어 있으면 [모두 해제], 아니면 [모두 체크] (체크해 둔 것 뒤에 나머지를 설정 순서대로)
$('warning').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pick-all]');
  if (!b) return;
  repick((ids) => (b.dataset.pickAll === '1' ? [...ids, ...pickList.map((a) => a.id).filter((id) => !ids.includes(id))] : []));
});
addEventListener('beforeunload', (e) => { if (notesDirty) e.preventDefault(); });

// 보고 있는 결산서를 Excel 로: 인쇄한 종이와 같은 모양(테두리 · 결재란 · A4 폭), 금액은 숫자, 합계는 함수
$('excel').addEventListener('click', () => {
  if (!$('paper').querySelector('.report')) return;
  if (type === 'donors') {
    // 보고 있는 종이(목록 또는 내역서) + 사람별 합계 · 봉헌 내역 (연말정산용 자료)
    downloadXlsx(`본당살림 봉헌자별 내역 ${donorsReport.year}.xlsx`, [paperSheet($('paper'), '봉헌자 조회'), ...donorsSheets()]);
    return;
  }
  if (type === 'diocese') {
    downloadXlsx(`본당살림 특별회계 결산서 ${currentValue()}.xlsx`, [monthSheetXlsx()]);
    return;
  }
  const name = `특별회계 ${TYPES[type].name}`;
  downloadXlsx(`본당살림 ${name} ${currentValue()}.xlsx`, [paperSheet($('paper'), TYPES[type].name)]);
});

// 인쇄할 때마다 종이 오른쪽 아래에 출력 일시를 찍는다 (Ctrl+P 로 인쇄해도 같음)
const printedAt = document.createElement('style');
document.head.append(printedAt);
window.addEventListener('beforeprint', () => {
  printedAt.textContent = `@page { @bottom-right { content: "출력 일시 ${formatDateTimeKST(new Date().toISOString())}"; font-size: 8pt; color: #555; } }`;
});
// 결재란을 고치면 기억해 둔 것도 바꾼다 (월 서류 셋이 같은 결재란을 쓰므로)
document.addEventListener('approval-changed', (e) => {
  if (monthReport && e.detail.doc === (monthReport.key.startsWith('week') ? 'week' : 'month')) {
    monthReport.approvalSteps = e.detail.titles;
    render(); // 결재란 높이가 바뀌면 빈 줄 수도 다시
    fitPaper();
  }
});

initPage('report').then(({ settings }) => {
  accountOrder = settings.accounts.map((a) => a.id);
  const thisYear = Number(todayKST().slice(0, 4));
  const firstYear = Number((settings.parish?.startDate ?? todayKST()).slice(0, 4));
  for (let y = thisYear; y >= Math.min(firstYear, thisYear); y--) $('year').append(new Option(`${y}년`, String(y)));
  const p = new URLSearchParams(location.search);
  // 결산 메뉴를 누르면 일일결산서 (날마다 뽑는 서류)
  type = TYPES[p.get('type')] ? p.get('type') : 'daily';
  const v = p.get(unitOf(type));
  if (!valid(v)) {
    autoDay = type === 'daily';
    return load(type, nowValue());
  }
  return load(type, unitOf(type) === 'week' ? sundayOf(v) : v);
}).catch((err) => {
  $('paper').innerHTML = `<p class="error">${esc(err.message)}</p>`;
});
