// Pruebas del cálculo de cuotas de una visacuota (services/InstallmentMath.ts). Sin dependencias:
//   npm run test:installments   →   sucrase-node scripts/installments.test.ts

import { suggestInstallmentCount } from '../services/InstallmentMath';
import {
  chargeDateForInstallment, chargedCount, cutForInstallment, nextInstallmentChargeDate, nextInstallmentCut,
} from '../services/InstallmentSchedule';
import { cycleRange, dayNum } from '../services/CardCycle';
import type { Account, CreditInstallment } from '../services/storage';

let failures = 0;
let checks = 0;

function check(name: string, cond: boolean, detail?: string): void {
  checks++;
  if (!cond) {
    failures++;
    console.log(`FALLA  ${name}${detail ? '  →  ' + detail : ''}`);
  }
}

function eq(name: string, total: number, monthly: number, expected: number): void {
  const got = suggestInstallmentCount(total, monthly);
  check(`${total} / ${monthly} → ${expected}`, got === expected, `se obtuvo ${got}`);
}

// Caso reportado: la cuota redondeada hacía sumar una cuota de más
eq('caso real Pricesmart', 1014.75, 84.5, 12);
eq('1000 en 12 cuotas de 83.33', 1000, 83.33, 12);
eq('1000 en 12 cuotas de 83.34', 1000, 83.34, 12);
eq('1000 en 6 cuotas de 166.67', 1000, 166.67, 6);
eq('1000 en 3 cuotas de 333.33', 1000, 333.33, 3);
eq('5000 en 24 cuotas de 208.33', 5000, 208.33, 24);
eq('9999.99 en 36 cuotas de 277.78', 9999.99, 277.78, 36);

// Cocientes exactos
eq('1200 / 100', 1200, 100, 12);
eq('360 / 10', 360, 10, 36);
eq('500 / 500', 500, 500, 1);
eq('84.5 * 12 / 84.5', 84.5 * 12, 84.5, 12);

// Cuota que no divide: la última cuota sale menor, se redondea hacia arriba
eq('1000 / 300', 1000, 300, 4);
eq('1000 / 99', 1000, 99, 11);
eq('1000 / 98', 1000, 98, 11);
eq('100 / 30', 100, 30, 4);
eq('250 / 100', 250, 100, 3);

// Borde de la tolerancia (5 % de una cuota)
eq('10.04 cuotas', 1004, 100, 10);
eq('10.06 cuotas', 1006, 100, 11);

// Menos de una cuota
eq('cuota mayor que el total', 50, 100, 1);
eq('0.98 cuotas', 98, 100, 1);

// Datos inválidos
eq('total cero', 0, 100, 0);
eq('cuota cero', 100, 0, 0);
eq('total negativo', -5, 10, 0);
eq('cuota negativa', 100, -10, 0);
eq('NaN', NaN, 10, 0);
eq('Infinity', Infinity, 10, 0);

// Nunca devuelve menos de 1 con datos válidos
for (const [t, m] of [[0.01, 1000], [1, 1e9], [5, 5.0001]] as [number, number][]) {
  check(`mínimo 1 con ${t}/${m}`, suggestInstallmentCount(t, m) >= 1);
}

// Recorrido de plazos comunes con cuota redondeada a centavos: nunca una cuota de más
for (const n of [3, 6, 9, 12, 18, 24, 36, 48]) {
  for (const total of [500, 1000, 1014.75, 2499.99, 4800, 10000, 15750.5]) {
    const monthly = Math.round((total / n) * 100) / 100;
    check(`${total} en ${n} cuotas (cuota ${monthly})`, suggestInstallmentCount(total, monthly) === n,
      `se obtuvo ${suggestInstallmentCount(total, monthly)}`);
  }
}

// ─────────────────────────────────────────────────────────────
// D-7: «Las cuotas se cargan el día…» por tarjeta
// ─────────────────────────────────────────────────────────────
{
  const d = (y: number, m: number, day: number, hh = 12) => new Date(y, m - 1, day, hh, 0, 0, 0);
  const ymd = (x: Date | null) => (x ? `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}` : 'null');
  const card = (extra: Partial<Account> = {}): Account => ({
    id: 'cb', name: 'BAC', type: 'credit', currency: 'Q', balance: 0, initialBalance: 0, color: '#fff', icon: 'card',
    isActive: true, createdAt: d(2026, 1, 1).toISOString(), cutoffDay: 9, paymentDueDay: 2, ...extra,
  });
  const inst = (extra: Partial<CreditInstallment> = {}): CreditInstallment => ({
    id: 'v', accountId: 'cb', name: 'Laptop', totalAmount: 6000, monthlyPayment: 500, totalInstallments: 12, paidInstallments: 0,
    startDate: d(2026, 8, 15).toISOString(), trackSince: d(2026, 8, 15).toISOString(), paidOffset: 0,
    currency: 'Q', category: 'shopping', isActive: true, ...extra,
  });
  const plain = card();
  const bac = card({ installmentChargeDay: 10 });
  const v = inst();

  let same = true;
  for (let n = 1; n <= 12; n++) if (ymd(chargeDateForInstallment(v, plain, n)) !== ymd(cutForInstallment(v, plain, n))) same = false;
  check('D-7 (a): sin el dato, el día de cargo es el corte (n = 1..12)', same);
  check('D-7 (a): préstamo sin tarjeta, igual que el corte', ymd(chargeDateForInstallment(v, undefined, 3)) === ymd(cutForInstallment(v, undefined, 3)));

  check('D-7 (b): corte 9 y cargo 10 → la cuota 2 (corte 9 oct) se carga el 10 sep', ymd(chargeDateForInstallment(v, bac, 2)) === '2026-09-10', ymd(chargeDateForInstallment(v, bac, 2)));
  check('D-7 (b): la cuota 1 no se carga antes de la compra (15 ago): queda en su corte', ymd(chargeDateForInstallment(v, bac, 1)) === '2026-09-09', ymd(chargeDateForInstallment(v, bac, 1)));
  const c2 = cutForInstallment(v, bac, 2)!;
  const r2 = cycleRange(bac, c2);
  const at2 = chargeDateForInstallment(v, bac, 2)!;
  check('D-7 (b): el cargo queda dentro del ciclo de su corte', dayNum(at2) >= dayNum(r2.from) && dayNum(at2) <= dayNum(r2.to));

  const c31 = card({ cutoffDay: 31, installmentChargeDay: 30 });
  const vf = inst({ startDate: d(2027, 1, 15).toISOString(), trackSince: d(2027, 1, 15).toISOString() });
  const feb = chargeDateForInstallment(vf, c31, 2)!;
  const febCut = cutForInstallment(vf, c31, 2)!;
  const febRange = cycleRange(c31, febCut);
  check('D-7 (c): corte 31 y cargo 30 en febrero se recorta (28 feb) y queda en el rango', ymd(feb) === '2027-02-28' && dayNum(feb) >= dayNum(febRange.from) && dayNum(feb) <= dayNum(febRange.to), ymd(feb));
  check('D-7 (c): en marzo, el 30', ymd(chargeDateForInstallment(vf, c31, 3)) === '2027-03-30');

  check('D-7 (e): el 9 oct van 2 cuotas cargadas', chargedCount(v, bac, d(2026, 10, 9)) === 2);
  check('D-7 (e): el 10 oct sube a 3 (antes subía el día del corte)', chargedCount(v, bac, d(2026, 10, 10)) === 3 && chargedCount(v, plain, d(2026, 10, 10)) === 2);
  check('próxima cuota: el 12 oct, «10 nov» con el dato; el corte sin él', ymd(nextInstallmentChargeDate(v, bac, d(2026, 10, 12))) === '2026-11-10'
    && ymd(nextInstallmentChargeDate(v, plain, d(2026, 10, 12))) === ymd(nextInstallmentCut(v, plain, d(2026, 10, 12))));
}

console.log(`\n${checks} comprobaciones, ${failures} fallos`);
process.exit(failures === 0 ? 0 : 1);
