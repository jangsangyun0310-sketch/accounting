// 교구보고 내역 줄 (교구 특별회계 결산서 양식): 통장마다 정해 둔 줄에 거래를 넣는다.
// 화면(거래 입력 · 결산서)과 장부 엔진이 함께 쓴다.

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
 * 본당발전기금 통장의 기본 줄 (교구 특별회계 결산서 양식): 수입은 모두 '본당발전기금'(이자 · 기타도),
 * 내용에 '재산조성비'라고 적은 수입만 재산조성비 (guessItem 이 그렇게 짐작한다. 직접 고른 줄은 그대로).
 */
export const DEVELOPMENT_FUND_ITEMS = [
  ...['본당발전기금', '재산조성비', '수입이자', '기타'].map(line('IN')),
  ...['관리 운영비', '재산세', '기타'].map(line('OUT')),
];

/** 내역 줄을 정하지 않은 통장의 기본 줄: 본당발전기금은 교구 양식 줄, 나머지는 DEFAULT_ITEMS */
export function defaultItemsFor(account) {
  return String(account?.name ?? '').replace(/\s/g, '').includes('발전기금') ? DEVELOPMENT_FUND_ITEMS : DEFAULT_ITEMS;
}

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
 * 내역을 고르지 않은 거래가 들어갈 줄 짐작 (거래 입력 화면의 처음 고른 값도 이것).
 *  1. 내용 글자가 줄 이름과 같거나 줄 이름을 품으면 그 줄 (긴 이름 먼저: '재산조성비'가 '재산'보다 먼저)
 *  2. 내용에 '이자'가 있으면 이자 줄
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
    const named = [...list].sort((a, b) => norm(b.name).length - norm(a.name).length)
      .find((i) => !isFund(i) && !isEtc(i) && !isInterest(i) && memo && memo.includes(norm(i.name)));
    return named ?? fund;
  }
  if (memo) {
    const exact = list.find((i) => norm(i.name) === memo);
    if (exact) return exact;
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
