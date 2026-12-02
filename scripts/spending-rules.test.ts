process.env.TZ = 'America/Guatemala';
// Pruebas de SpendingRules (D-1: las transferencias por aclarar no cuentan en ninguna pantalla). Sin dependencias:
//   npm run test:spending-rules   →   sucrase-node scripts/spending-rules.test.ts

import {
  countsAsExpense, countsAsIncome, isNeutralTx, isOutOfTotals, isPendingTransfer, migrateTransferDismissals,
  pendingTransfersOf, planSetTransferExternal,
} from '../services/SpendingRules';
import { pendingTransferItems, transferQuestionKey } from '../services/TransferQuestions';
import type { Transaction } from '../services/storage';

let failures = 0;
let checks = 0;

function check(name: string, cond: boolean, detail?: string): void {
  checks++;
  if (!cond) {
    failures++;
    console.log(`FALLA  ${name}${detail ? '  →  ' + detail : ''}`);
  }
}

function tx(id: string, type: Transaction['type'], amount: number, category: string, extra: Partial<Transaction> = {}): Transaction {
  return { id, amount, description: id, category, date: '2026-07-10T18:00:00.000Z', type, source: 'sms', currency: 'Q', ...extra };
}
const exp = (id: string, amount: number, category: string, extra: Partial<Transaction> = {}) => tx(id, 'expense', amount, category, extra);
const inc = (id: string, amount: number, category: string, extra: Partial<Transaction> = {}) => tx(id, 'income', amount, category, extra);

// ═════════════ Reglas ═════════════
console.log('Reglas');
{
  const smsOut = exp('s1', 100, 'transfer');
  check('SMS gasto «transfer»: por aclarar', isPendingTransfer(smsOut) && isOutOfTotals(smsOut) && !countsAsExpense(smsOut));
  const manualOut = exp('m1', 100, 'transfer', { source: 'manual' });
  check('manual gasto «transfer»: cuenta', !isPendingTransfer(manualOut) && countsAsExpense(manualOut));
  const external = exp('x1', 100, 'transfer', { transferExternal: true });
  check('con transferExternal: cuenta', !isPendingTransfer(external) && countsAsExpense(external));
  const pair = exp('p1', 100, 'transfer', { transferPairId: 'tp_1' });
  check('par: neutro', isNeutralTx(pair) && !isPendingTransfer(pair) && !countsAsExpense(pair));
  const card = exp('c1', 100, 'transfer', { cardPayment: { cardId: 'c', cutKey: '2026-07-01' } });
  check('pago de tarjeta: neutro', isNeutralTx(card) && !countsAsExpense(card));
  const neutral = tx('t1', 'transfer', 100, 'transfer');
  check('type transfer: neutro', isNeutralTx(neutral) && !countsAsExpense(neutral) && !countsAsIncome(neutral));
  const smsIn = inc('i1', 200, 'transfer_in');
  check('SMS ingreso «transfer_in»: por aclarar', isPendingTransfer(smsIn) && !countsAsIncome(smsIn));
  const salary = inc('i2', 200, 'salary');
  check('SMS ingreso «salary»: cuenta', !isPendingTransfer(salary) && countsAsIncome(salary));
  check('gasto normal cuenta como gasto y no como ingreso', countsAsExpense(exp('f', 5, 'food')) && !countsAsIncome(exp('f', 5, 'food')));
  check('ingreso con categoría «transfer» (no transfer_in) cuenta', countsAsIncome(inc('i3', 5, 'transfer')));
}

// ═════════════ Resumen ═════════════
console.log('Resumen de por aclarar');
{
  const list = [
    exp('a', 100.105, 'transfer'), exp('b', 50, 'transfer', { currency: 'USD' }),
    inc('c', 300, 'transfer_in'), inc('d', 20, 'transfer_in', { currency: 'USD' }),
    exp('e', 77, 'transfer', { currency: 'EUR' }),
    exp('f', 999, 'transfer', { source: 'manual' }), exp('g', 10, 'food'),
    { ...exp('h', 40, 'transfer'), currency: undefined as unknown as 'Q' },
  ];
  const p = pendingTransfersOf(list);
  check('cuenta 6 (incluye EUR y sin moneda)', p.count === 6, String(p.count));
  check('Q y USD por separado', p.outQ === 140.11 && p.inQ === 300 && p.outUSD === 50 && p.inUSD === 20, JSON.stringify(p));
  check('ids', p.txIds.join(',') === 'a,b,c,d,e,h', p.txIds.join(','));
  check('vacío', pendingTransfersOf([]).count === 0);

  const items = pendingTransferItems([
    exp('n', 10, 'transfer', { date: '2026-07-12T10:00:00.000Z' }),
    exp('o', 10, 'transfer', { date: '2026-07-01T10:00:00.000Z' }),
    exp('m', 10, 'transfer', { source: 'manual' }),
  ]);
  check('pendingTransferItems: solo SMS, más viejos primero', items.map(i => i.txId).join(',') === 'o,n' && items.every(i => i.reason === 'old' && i.direction === 'out'));
}

// ═════════════ Marcar y migrar ═════════════
console.log('Marcar y migrar');
{
  const t = exp('s1', 100, 'transfer');
  const on = planSetTransferExternal(t, true);
  check('marcar pone transferExternal', on.transferExternal === true && on.amount === 100 && on.category === 'transfer');
  const off = planSetTransferExternal(on, false);
  check('desmarcar quita el campo', !('transferExternal' in off) && isPendingTransfer(off));

  const txs = [exp('a', 1, 'transfer'), exp('b', 1, 'transfer'), exp('c', 1, 'transfer', { source: 'manual' }), tx('d', 'transfer', 1, 'transfer')];
  const keys = [transferQuestionKey('a'), transferQuestionKey('c'), transferQuestionKey('d'), 'dup|x|y'];
  const r1 = migrateTransferDismissals(txs, keys);
  check('migración: marca solo los pendientes con «tq|id»', r1.changed && r1.txs[0].transferExternal === true
    && !r1.txs[1].transferExternal && !r1.txs[2].transferExternal && !r1.txs[3].transferExternal);
  const r2 = migrateTransferDismissals(r1.txs, keys);
  check('migración: idempotente', r2.changed === false && r2.txs === r1.txs);
  const r3 = migrateTransferDismissals(txs, []);
  check('migración: sin ignorados no cambia nada', r3.changed === false && r3.txs === txs);
}

console.log(`\n${checks} comprobaciones, ${failures} fallos`);
if (failures > 0) process.exit(1);
