// Módulo PURO (sin react-native ni AsyncStorage): ÚNICA fuente de verdad de qué movimientos cuentan como gasto o
// ingreso en las cifras que ve la persona (anillo, Estadísticas, score, avisos, widget, Asesor). De ./storage
// solo `import type`.
//
// Reglas (D-1):
//  - Neutro: un traslado entre cuentas propias (type 'transfer'), la mitad de un par (transferPairId) o un pago
//    de tarjeta (cardPayment). Nunca es gasto ni ingreso.
//  - «Por aclarar»: un SMS de transferencia (gasto con categoría 'transfer' o ingreso con 'transfer_in') que no es
//    neutro y que la persona no marcó como externo (transferExternal). No suma hasta que se aclare.
//  - Los registros A MANO con categoría Transferencia sí cuentan: la persona los anotó como gasto a propósito.
//  - Los saldos de las cuentas no se rigen por estas reglas (ver Balances.accountEffect): el dinero sí salió.
import type { Transaction } from './storage';
import { transferQuestionKey } from './TransferQuestions';

/** Traslado entre cuentas propias, mitad de un par o pago de tarjeta: no es gasto ni ingreso. */
export function isNeutralTx(t: Transaction): boolean {
  return t.type === 'transfer' || !!t.transferPairId || !!t.cardPayment;
}

/** SMS de transferencia sin destino aclarado: no cuenta como gasto ni como ingreso hasta que se aclare. */
export function isPendingTransfer(t: Transaction): boolean {
  if (t.source !== 'sms' || isNeutralTx(t) || t.transferExternal) return false;
  return (t.type === 'expense' && t.category === 'transfer') || (t.type === 'income' && t.category === 'transfer_in');
}

/** Fuera de los totales: neutro o por aclarar. */
export function isOutOfTotals(t: Transaction): boolean {
  return isNeutralTx(t) || isPendingTransfer(t);
}

/** ¿Suma como gasto en las cifras? */
export function countsAsExpense(t: Transaction): boolean {
  return t.type === 'expense' && !isOutOfTotals(t);
}

/** ¿Suma como ingreso en las cifras? */
export function countsAsIncome(t: Transaction): boolean {
  return t.type === 'income' && !isOutOfTotals(t);
}

export interface PendingTransfers {
  count: number;
  /** Salidas por aclarar en quetzales (los movimientos sin moneda cuentan como Q). */
  outQ: number;
  /** Entradas por aclarar en quetzales. */
  inQ: number;
  outUSD: number;
  inUSD: number;
  txIds: string[];
}

function round2(n: number): number {
  return Math.round((isFinite(n) ? n : 0) * 100) / 100;
}

/** Resumen de las transferencias por aclarar. Otras monedas (EUR, £) solo suman en count y txIds. */
export function pendingTransfersOf(txs: Transaction[]): PendingTransfers {
  const r: PendingTransfers = { count: 0, outQ: 0, inQ: 0, outUSD: 0, inUSD: 0, txIds: [] };
  for (const t of txs) {
    if (!isPendingTransfer(t)) continue;
    r.count++;
    r.txIds.push(t.id);
    const cur = t.currency ?? 'Q';
    const out = t.type === 'expense';
    if (cur === 'Q') { if (out) r.outQ += t.amount; else r.inQ += t.amount; }
    else if (cur === 'USD') { if (out) r.outUSD += t.amount; else r.inUSD += t.amount; }
  }
  r.outQ = round2(r.outQ);
  r.inQ = round2(r.inQ);
  r.outUSD = round2(r.outUSD);
  r.inUSD = round2(r.inUSD);
  return r;
}

/** «A otra persona» / «Ingreso externo» (true) o «Volver a por aclarar» (false). No toca nada más. */
export function planSetTransferExternal(tx: Transaction, external: boolean): Transaction {
  if (external) return { ...tx, transferExternal: true };
  const { transferExternal: _ext, ...rest } = tx;
  return rest;
}

/**
 * Migración transfer_external_v1: las preguntas que ya se contestaron con «A otra persona» (clave «tq|id» en la
 * lista de ignorados) pasan a tener transferExternal, para que sigan contando como gasto o ingreso. Idempotente:
 * solo toca los que hoy son «por aclarar».
 */
export function migrateTransferDismissals(
  txs: Transaction[],
  ignoredKeys: string[],
): { txs: Transaction[]; changed: boolean } {
  const ignored = new Set(ignoredKeys);
  let changed = false;
  const next = txs.map(t => {
    if (!isPendingTransfer(t) || !ignored.has(transferQuestionKey(t.id))) return t;
    changed = true;
    return planSetTransferExternal(t, true);
  });
  return { txs: changed ? next : txs, changed };
}
