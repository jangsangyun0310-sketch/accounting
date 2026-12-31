// 교구보고 내역 줄 (교구 특별회계 결산서 양식): 통장마다 정해 둔 줄에 거래를 넣는다.
// 화면(거래 입력 · 결산서)과 장부 엔진이 함께 쓴다.
import { sumAmounts } from './money.js';

/** 내역 줄을 정하지 않은 통장의 기본 줄 (id 없음) */
export const DEFAULT_ITEMS = [
  { id: null, direction: 'IN', name: '수입' },
  { id: null, direction: 'IN', name: '수입이자' },
  { id: null, direction: 'IN', name: '기타' },
  { id: null, direction: 'OUT', name: '지출' },
  { id: null, direction: 'OUT', name: '기타' },
];

const line = (direction) => (name) => ({ id: null, direction, name });
/**
 * 본당발전기금 통장의 기본 줄 (교구 특별회계 결산서 양식): 수입은 모두 '본당발전기금'(이자도),
 * 내용에 '재산조성비'라고 적은 수입만 재산조성비, '성탄나눔' 같은 기타 글자가 있으면 기타
 * (guessItem 이 그렇게 짐작한다. 직접 고른 줄은 그대로).
 */
export const DEVELOPMENT_FUND_ITEMS = [
  ...['재산조성비', '수입이자', '본당발전기금', '기타'].map(line('IN')),
  ...['관리비', '기타'].map(line('OUT')),
];

/**
 * 교구 특별회계 결산서의 통장별 줄 (통장 이름에 match 글자가 들어 있으면).
 * 실제로 교구에 낸 2026년 6월말 결산서(사용자 사진)와 같은 줄 · 순서.
 */
const DIOCESE_PRESETS = [
  { match: '발전', items: DEVELOPMENT_FUND_ITEMS },
  { match: '2차헌금', in: ['2차헌금', '수입이자'], out: ['교구납부', '기타'] },
  { match: '성소', in: ['회비', '수입이자', '기타'], out: ['교구 납부', '기타'] },
  { match: '퇴직', in: ['적립금', '수입이자'], out: ['퇴직금'] },
];

/** 내역 줄을 정하지 않은 통장의 기본 줄: 교구 양식에 있는 통장은 양식 줄, 나머지는 DEFAULT_ITEMS */
export function defaultItemsFor(account) {
  const name = String(account?.name ?? '').replace(/\s/g, '');
  const p = DIOCESE_PRESETS.find((x) => name.includes(x.match));
  if (!p) return DEFAULT_ITEMS;
  return p.items ?? [...p.in.map(line('IN')), ...p.out.map(line('OUT'))];
}

/** 내용에 이 글자가 있으면 '기타' 줄 (성소 후원회비의 미사예물, 2차 헌금의 초남이성지 — 사용자 2026-12-02) */
const ETC_WORDS = ['미사예물', '초남이', '이웃돕기']; // 이웃돕기: 불우이웃돕기는 성당 관리 운영비가 아님
/** 지출 내용에 이 글자가 있으면 '기타' 줄: 2차헌금 중 본당발전 몫은 교구납부가 아니라 본당 특별회계로 (6월 결산서 "본당발전-특별회계") */
const ETC_OUT_WORDS = ['본당발전'];
/** 수입 내용에 이 글자가 있으면 '기타' 줄: 성탄나눔후원은 본당발전기금이 아니라 기타 (사용자 2026-12-17) */
const ETC_IN_WORDS = ['성탄나눔'];
/** 이 거래 내용이 '기타' 줄로 가는 글자를 품었는지 */
const etcWordIn = (memo, direction) =>
  [...ETC_WORDS, ...(direction === 'OUT' ? ETC_OUT_WORDS : ETC_IN_WORDS)].some((w) => memo.includes(w));

/** 내역 줄로 쓸 수 없는 이름 (결산서에 따로 있는 줄) */
export const RESERVED_ITEM_NAMES = ['전년도이월금', '수입계', '지출계', '잔액'];

const norm = (s) => String(s ?? '').replace(/\s/g, '');
const isEtc = (i) => norm(i.name) === '기타';
const isInterest = (i) => norm(i.name).includes('이자');
const isFund = (i) => norm(i.name).includes('발전기금');

/** 그 통장의 교구보고 내역 줄: 정해 둔 줄, 없으면 기본 줄 */
export function itemsOf(account) {
  return account?.items?.length ? account.items : defaultItemsFor(account);
}

/**
 * 성소 후원회비에 합쳐 보고할 정기예탁 통장들 (이름에 '성소'와 '예탁'). 교구 양식: 정기예탁으로 관리해도 지출이 아니다.
 * a 가 성소 후원회비 통장(이름에 '성소', '예탁'은 없음)이 아니면 빈 목록. 그런 통장이 둘이면 앞의 것에만 합친다.
 */
export function depositsOf(a, accounts) {
  const [seongso, deposit] = [(x) => norm(x.name).includes('성소'), (x) => norm(x.name).includes('예탁')];
  const main = accounts.find((x) => seongso(x) && !deposit(x));
  return main && main.id === a.id ? accounts.filter((x) => seongso(x) && deposit(x)) : [];
}

/**
 * 교구보고용 통장 목록: 성소 후원 정기예탁을 성소 후원회비 통장에 합친다 (이월금 · 거래 · 잔액).
 * 두 통장끼리 옮긴 돈은 수입 · 지출이 아니므로 뺀다. 내역 줄 · 이름 · 비고는 성소 후원회비 통장 것.
 */
export function mergeDeposits(accounts) {
  const merged = new Set();
  const list = accounts.map((a) => {
    const deposits = depositsOf(a, accounts);
    if (!deposits.length) return a;
    deposits.forEach((d) => merged.add(d.id));
    const group = [a, ...deposits];
    const names = new Set(group.map((x) => x.name));
    const sum = (k) => sumAmounts(group.map((x) => x[k]));
    return {
      ...a,
      prev: sum('prev'),
      end: sum('end'),
      rows: group.flatMap((x) => x.rows)
        .filter((t) => !(t.kind === 'TRANSFER' && names.has(t.counterpartName)))
        .sort((x, y) => x.date.localeCompare(y.date) || x.id - y.id),
    };
  });
  return list.filter((a) => !merged.has(a.id));
}

/**
 * 내역을 고르지 않은 거래가 들어갈 줄 짐작 (거래 입력 화면의 처음 고른 값도 이것).
 *  1. 내용 글자가 줄 이름과 같거나 줄 이름을 품으면 그 줄 (긴 이름 먼저: '재산조성비'가 '재산'보다 먼저)
 *  2. 내용에 '미사예물'이 있으면 기타 줄, '이자'가 있으면 이자 줄
 *  3. 아니면 이자 · 기타가 아닌 첫 줄 (없으면 첫 줄)
 * 발전기금 줄이 있는 수입(본당발전기금 통장): 수입은 모두 발전기금 줄. 내용에 다른 줄 이름(예: '재산조성비')을
 *   적었을 때만 그 줄 — 이자 · 기타도 발전기금 줄로 (사용자 요청 2026-12-02)
 * @param {{direction:string, name:string}[]} items 그 통장의 내역 줄
 * @param {{direction:string, memo?:string}} t
 */
export function guessItem(items, t) {
  const list = items.filter((i) => i.direction === t.direction);
  if (!list.length) return null;
  const memo = norm(t.memo);
  const fund = t.direction === 'IN' && list.find(isFund);
  if (fund) {
    if (memo && etcWordIn(memo, t.direction)) {
      const etc = list.find(isEtc);
      if (etc) return etc;
    }
    const named = [...list].sort((a, b) => norm(b.name).length - norm(a.name).length)
      .find((i) => !isFund(i) && !isEtc(i) && !isInterest(i) && memo && memo.includes(norm(i.name)));
    return named ?? fund;
  }
  if (memo) {
    const exact = list.find((i) => norm(i.name) === memo);
    if (exact) return exact;
    // 미사예물 · 초남이성지 는 줄 이름(예: '2차헌금')이 함께 적혀 있어도 기타
    if (etcWordIn(memo, t.direction)) {
      const etc = list.find(isEtc);
      if (etc) return etc;
    }
    const hit = [...list].sort((a, b) => norm(b.name).length - norm(a.name).length)
      .find((i) => !isEtc(i) && memo.includes(norm(i.name)));
    if (hit) return hit;
    if (memo.includes('이자')) {
      const interest = list.find(isInterest);
      if (interest) return interest;
    }
  }
  return list.find((i) => !isEtc(i) && !isInterest(i)) ?? list[0];
}

/** 거래가 들어갈 줄: 고른 줄(그 통장 · 같은 수입/지출 줄일 때), 아니면 짐작 */
export function itemFor(items, t) {
  const chosen = t.itemId != null && items.find((i) => i.id === t.itemId && i.direction === t.direction);
  return chosen || guessItem(items, t);
}
