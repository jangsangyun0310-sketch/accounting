// 교구보고 내역 줄 고치기 (창): 통장 하나의 수입 · 지출 내역 줄(이름 · 순서), 전년도 이월금, 줄마다 개시 전 누계.
// 교구보고의 <통장> 옆 [내역 고치기]에서 연다. 저장하면 true, 그냥 닫으면 false.
import { api, esc } from './api.js';
import { attempt, bindAmountInput } from './ui.js';
import { formatWon } from './shared/money.js';
import { defaultItemsFor, depositsOf } from './shared/items.js';

const won = (v) => Number(String(v ?? '').replace(/\D/g, '')) || 0;

export async function editAccountItems(accountId) {
  const settings = await api('/api/settings');
  const a = settings.accounts.find((x) => x.id === accountId);
  if (!a) return false;
  // 확인할 초기잔액: 성소 후원회비는 합쳐 보고하는 정기예탁까지
  const openingBalance = [a, ...depositsOf(a, settings.accounts.filter((x) => x.fundCode === a.fundCode))]
    .reduce((n, x) => n + x.openingBalance, 0);
  const startYear = Number(settings.parish.startDate.slice(0, 4));
  const rows = (dir) => a.items.filter((i) => i.direction === dir)
    .map((i) => ({ id: i.id, name: i.name, opening: i.openingAmount ? formatWon(i.openingAmount) : '' }));
  const blank = (name) => ({ id: null, name, opening: '' });
  // 정한 줄이 없으면 지금 교구보고에 나오는 기본 줄을 채워 둔다 (본당발전기금은 교구 양식 줄)
  const preset = (dir) => defaultItemsFor(a).filter((i) => i.direction === dir).map((i) => blank(i.name));
  const draft = {
    carryIn: a.carryIn == null ? '' : formatWon(a.carryIn),
    IN: a.items.length ? rows('IN') : preset('IN'),
    OUT: a.items.length ? rows('OUT') : preset('OUT'),
  };

  const dlg = document.createElement('dialog');
  dlg.className = 'items-dialog';
  document.body.append(dlg);
  const $f = (root, name) => root.querySelector(`[name="${name}"]`);

  /** 창에 적힌 값을 draft 로 */
  const read = () => {
    draft.carryIn = $f(dlg, 'carryIn').value;
    for (const dir of ['IN', 'OUT']) {
      draft[dir] = [...dlg.querySelectorAll(`[data-item-dir="${dir}"]`)].map((row) => ({
        id: row.dataset.itemId ? Number(row.dataset.itemId) : null,
        name: $f(row, 'name').value,
        opening: $f(row, 'opening').value,
      }));
    }
  };

  /** 확인: 전년도 이월금 + 개시 전 수입 누계 − 개시 전 지출 누계 = 초기잔액 */
  const checkHtml = () => {
    if (draft.carryIn.trim() === '') {
      return '<p class="help">전년도 이월금을 비워 두면 개시일 잔액(초기잔액)을 전년도 이월금으로 보고, 개시 전 누계는 쓰지 않습니다.</p>';
    }
    const sumOf = (dir) => draft[dir].filter((x) => x.name.trim()).reduce((n, x) => n + won(x.opening), 0);
    const total = won(draft.carryIn) + sumOf('IN') - sumOf('OUT');
    const ok = total === openingBalance;
    return `<p class="${ok ? 'help' : 'error'}">확인: 전년도 이월금 + 개시 전 수입 누계 − 개시 전 지출 누계 = <b>${formatWon(total)}원</b>
      ${ok ? `✔ 초기잔액(${formatWon(openingBalance)}원)과 같습니다.`
      : `⚠ 초기잔액 ${formatWon(openingBalance)}원과 ${formatWon(Math.abs(total - openingBalance))}원 다릅니다. 금액을 확인하세요.`}</p>`;
  };

  const table = (dir, label) => `
    <table class="grid edit items-table">
      <thead><tr><th class="order"></th><th>${label} 내역 줄</th>
        <th class="num" title="${startYear}년 1월 1일부터 운영 개시일 전날까지 이 줄에 쌓인 금액">개시 전 누계(원)</th><th></th></tr></thead>
      <tbody>${draft[dir].map((x, i) => `
        <tr data-item-dir="${dir}" data-item-id="${x.id ?? ''}">
          <td class="order"><button type="button" class="secondary small" data-up="${i}" ${i ? '' : 'disabled'} aria-label="위로">▲</button></td>
          <td><input name="name" maxlength="30" value="${esc(x.name)}" placeholder="줄 이름"></td>
          <td><input name="opening" value="${esc(x.opening)}" placeholder="0"></td>
          <td><button type="button" class="danger small" data-remove="${i}">빼기</button></td>
        </tr>`).join('')}</tbody>
      <tfoot><tr><td></td><td colspan="3"><button type="button" class="secondary small" data-add="${dir}">+ ${label} 줄 추가</button></td></tr></tfoot>
    </table>`;

  const draw = () => {
    dlg.innerHTML = `
      <div class="items-editor">
        <h3>'${esc(a.name)}' 교구보고 내역</h3>
        <p class="help">교구보고에 이 순서대로 나옵니다. 전년도 이월금 · 수입계 · 지출계 · 잔액 줄은 따로 있어 적지 않습니다.
          거래를 입력할 때 이 줄 중 하나를 고르고, 거래 '내용'은 비고에 들어갑니다. 이름을 지운 줄은 저장할 때 빠집니다.</p>
        <label class="carry">전년도 이월금 (${startYear - 1}년 12월 잔액, 원) <input name="carryIn" value="${esc(draft.carryIn)}" placeholder="비워 두면 초기잔액"></label>
        <p class="help">본당살림을 ${startYear}년 중간(${esc(settings.parish.startDate)})부터 썼다면, ${startYear}년 교구보고가 맞도록 전년도 이월금과
          줄마다 <b>개시 전 누계</b>(${startYear}년 1월 1일 ~ 개시 전날)를 한 번 적어 주세요. 예전 결산서의 '누계' 칸 금액입니다.
          ${startYear + 1}년부터는 장부에서 저절로 계산됩니다.</p>
        <div class="items-cols">${table('IN', '수입')}${table('OUT', '지출')}</div>
        <div class="items-check">${checkHtml()}</div>
        <div class="dialog-actions">
          <button type="button" data-save>저장</button>
          <button type="button" class="secondary" data-close>취소</button>
        </div>
      </div>`;
    dlg.querySelectorAll('input[name="opening"], input[name="carryIn"]').forEach(bindAmountInput);
  };

  return new Promise((resolve) => {
    let saved = false;
    const finish = () => { dlg.close(); };
    dlg.addEventListener('close', () => { dlg.remove(); resolve(saved); });
    dlg.addEventListener('input', () => { read(); dlg.querySelector('.items-check').innerHTML = checkHtml(); });
    dlg.addEventListener('click', async (e) => {
      const t = e.target.closest('button');
      if (!t || t.disabled) return;
      const dir = t.closest('[data-item-dir]')?.dataset.itemDir;
      if (t.dataset.add) { read(); draft[t.dataset.add].push(blank('')); draw(); [...dlg.querySelectorAll(`[data-item-dir="${t.dataset.add}"] input[name="name"]`)].at(-1)?.focus(); return; }
      if (t.dataset.up !== undefined) { read(); const i = Number(t.dataset.up); const l = draft[dir]; [l[i - 1], l[i]] = [l[i], l[i - 1]]; draw(); return; }
      if (t.dataset.remove !== undefined) {
        read();
        const i = Number(t.dataset.remove);
        const x = draft[dir][i];
        const used = a.items.find((y) => y.id === x.id)?.txCount ?? 0;
        if (used && !confirm(`'${x.name}' 줄을 고른 거래가 ${used}건 있습니다. 빼면 그 거래들은 내용 글자로 짐작한 줄에 들어갑니다 (저장해야 반영). 뺄까요?`)) return;
        draft[dir].splice(i, 1);
        draw();
        return;
      }
      if (t.hasAttribute('data-close')) { finish(); return; }
      if (t.hasAttribute('data-save')) {
        read();
        const body = {
          carryIn: draft.carryIn.trim() === '' ? null : draft.carryIn,
          items: ['IN', 'OUT'].flatMap((d) => draft[d].filter((x) => x.name.trim())
            .map((x) => ({ id: x.id, direction: d, name: x.name.trim(), openingAmount: x.opening || 0 }))),
        };
        t.disabled = true;
        if (await attempt(() => api(`/api/accounts/${a.id}/items`, { method: 'PUT', body }), '교구보고 내역을 저장했습니다.')) {
          saved = true;
          finish();
        } else t.disabled = false;
      }
    });
    draw();
    dlg.showModal();
  });
}
