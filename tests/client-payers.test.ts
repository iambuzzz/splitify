import { describe, expect, it } from 'vitest';
import { groupCsv } from '../apps/client/src/data/csv';
import { ME, type State, balancesOf, current, explainBalance, myEffect, paidFrom, payerAmounts, payerNames, payersAt, reducer, seed, versionChanges } from '../apps/client/src/data/model';
import { expenseShareText } from '../apps/client/src/data/share';

const nets = (s: State, g: string) => Object.fromEntries(balancesOf(s, g).map((b) => [b.memberId, b.amount]));
const paidOf = (r: ReturnType<typeof paidFrom>) => Object.fromEntries((r.payers ?? []).map((p) => [p.memberId, p.amount]));
const name = (id: string) => ({ [ME]: 'You', bilal: 'Bilal', chitra: 'Chitra', dev: 'Dev' })[id] ?? id;

/** ₹1,000 dinner for all four; Asha (me) paid ₹700 and Bilal ₹300. */
const dinner = () =>
  reducer(seed(), {
    type: 'add_expense', id: 'x', groupId: 'goa', title: 'Beach shack', icon: 'food', total: 100000n,
    payers: [{ memberId: ME, amount: 70000n }, { memberId: 'bilal', amount: 30000n }],
    split: { method: 'equal', members: [ME, 'bilal', 'chitra', 'dev'] },
  });
const bill = (s: State) => s.expenses.find((e) => e.id === 'x')!;

describe('who paid, from the form', () => {
  it('one person pays it all, whatever was typed before', () => {
    expect(paidOf(paidFrom(100000n, ['dev'], { dev: '5' }, 's'))).toEqual({ dev: 100000n });
  });

  it('people with nothing typed share what is left equally, to the paisa', () => {
    expect(paidOf(paidFrom(100000n, [ME, 'dev'], {}, 's'))).toEqual({ [ME]: 50000n, dev: 50000n });
    expect(paidOf(paidFrom(100000n, [ME, 'dev'], { [ME]: '700' }, 's'))).toEqual({ [ME]: 70000n, dev: 30000n });
    const three = paidFrom(100000n, [ME, 'dev', 'bilal'], {}, 's').payers!;
    expect(three.reduce((a, p) => a + p.amount, 0n)).toBe(100000n);
    expect(three.map((p) => p.amount).sort()).toEqual([33333n, 33333n, 33334n]);
  });

  it('never saves amounts that miss the total, and says what is off', () => {
    const off = (typed: Record<string, string>, picked = [ME, 'dev'], total: bigint | null = 100000n) => {
      const r = paidFrom(total, picked, typed, 's');
      expect(r.payers).toBeNull();
      return r.hint;
    };
    expect(off({ [ME]: '700', dev: '200' })).toBe('₹100 still to add');
    expect(off({ [ME]: '700', dev: '400' })).toBe('₹100 more than the bill');
    expect(off({ [ME]: '1,000' })).toMatch(/already cover the bill/);
    expect(off({ [ME]: '0' })).toMatch(/paid nothing/);
    expect(off({ [ME]: '1.2.3' })).toMatch(/Type amounts/);
    expect(off({}, [])).toBe('Pick who paid.');
    expect(off({}, [ME, 'dev'], null)).toBe('');
  });
});

describe('a bill several people paid', () => {
  it('each payer gets back what they paid minus their own share', () => {
    const before = nets(seed(), 'goa');
    const s = dinner();
    const after = nets(s, 'goa');
    const diff = (m: string) => after[m]! - before[m]!;
    expect([ME, 'bilal', 'chitra', 'dev'].map(diff)).toEqual([45000n, 5000n, -25000n, -25000n]);
    expect(Object.values(after).reduce((a, b) => a + b, 0n)).toBe(0n);
    expect(myEffect(bill(s))).toBe(45000n);
    const mine = explainBalance(s, 'goa');
    expect(mine.expenses.find((e) => e.id === 'x')).toMatchObject({ paid: 70000n, share: 25000n, effect: 45000n });
    expect(mine.paid - mine.share + mine.sent - mine.received).toBe(mine.balance);
  });

  it('everyone who paid can edit it; taking someone off takes that away, and history says who paid what', () => {
    let s = dinner();
    expect(bill(s).owners).toEqual([ME, 'bilal']);
    s = reducer(s, { type: 'edit_expense', id: 'x', title: 'Beach shack', total: 100000n, payers: [{ memberId: ME, amount: 100000n }], split: current(bill(s)).split }, 'bilal');
    expect(bill(s).owners).toEqual([ME]);
    const [v1, v2] = bill(s).versions;
    const changes = versionChanges(v1!, v2!, 'x');
    expect(changes).toEqual([{ kind: 'payers', from: v1!.payers, to: v2!.payers }]);
    expect(payerAmounts(v1!.payers!, name)).toBe('You ₹700 · Bilal ₹300');
  });

  it('a suggested total keeps who paid, in the same proportion, and still adds up when accepted', () => {
    let s = reducer(dinner(), { type: 'suggest', id: 'x', total: 90001n, split: { method: 'equal', members: [ME, 'dev'] }, reason: 'Discount' }, 'dev');
    const sg = bill(s).suggestions[0]!;
    expect(sg.payers.reduce((a, p) => a + p.amount, 0n)).toBe(90001n);
    s = reducer(s, { type: 'decide', id: 'x', suggestionId: sg.id, accept: true }, 'bilal');
    expect(bill(s).payers).toEqual(sg.payers);
    expect(bill(s).payers.map((p) => p.memberId)).toEqual([ME, 'bilal']);
    expect(Object.values(nets(s, 'goa')).reduce((a, b) => a + b, 0n)).toBe(0n);
    // A bill too small for everyone who paid drops whoever would be at ₹0, as the server refuses that.
    expect(payersAt([{ memberId: ME, amount: 99999n }, { memberId: 'dev', amount: 1n }], 100n, 'x')).toEqual([{ memberId: ME, amount: 100n }]);
  });

  it('the export and the shared text count every payer', () => {
    const s = dinner();
    expect(groupCsv(s, 'goa')).toMatch(/Beach shack,Dining out,1000\.00,INR,450\.00,50\.00,-250\.00,-250\.00/);
    expect(expenseShareText(s, bill(s), 'link', false)).toContain('Paid by Asha and Bilal, split equally among 4.');
  });

  it('names read as a sentence, me first', () => {
    const p = (...ids: string[]) => ids.map((memberId, i) => ({ memberId, amount: BigInt(i + 1) }));
    expect(payerNames(p('dev'), name)).toBe('Dev');
    expect(payerNames(p('dev', ME), name)).toBe('You and Dev');
    expect(payerNames(p('dev', 'bilal', ME), name)).toBe('You, Bilal and Dev');
    expect(payerNames(p('dev', 'bilal', 'chitra', ME), name)).toBe('You, Chitra and 2 others');
  });
});
