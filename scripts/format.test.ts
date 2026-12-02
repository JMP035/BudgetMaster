process.env.TZ = 'America/Guatemala';
// Pruebas de los ayudantes de texto de services/format.ts (plural, saludo según la hora y, más abajo, fechas).
//   npm run test:format   →   sucrase-node scripts/format.test.ts

import { formatMoney, formatNumber, greetingFor, plural } from '../services/format';

let failures = 0;
let checks = 0;

function check(name: string, cond: boolean, detail?: string): void {
  checks++;
  if (!cond) {
    failures++;
    console.log(`FALLA  ${name}${detail ? '  →  ' + detail : ''}`);
  }
}

const eq = (name: string, got: string, want: string) => check(name, got === want, `${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);

// ═════════════ plural ═════════════
console.log('plural');
{
  eq('1 → singular', plural(1, 'día', 'días'), '1 día');
  eq('0 → plural', plural(0, 'día', 'días'), '0 días');
  eq('2 → plural', plural(2, 'día', 'días'), '2 días');
  eq('frase compuesta', plural(1, 'gasto fijo pendiente', 'gastos fijos pendientes'), '1 gasto fijo pendiente');
  eq('frase compuesta en plural', plural(3, 'gasto fijo pendiente', 'gastos fijos pendientes'), '3 gastos fijos pendientes');
}

// ═════════════ greetingFor ═════════════
console.log('greetingFor');
{
  const at = (h: number, m = 0) => new Date(2026, 11, 2, h, m);
  eq('0:30 → Buenos días', greetingFor(at(0, 30)), 'Buenos días');
  eq('9:00 → Buenos días', greetingFor(at(9)), 'Buenos días');
  eq('11:59 → Buenos días', greetingFor(at(11, 59)), 'Buenos días');
  eq('12:00 → Buenas tardes', greetingFor(at(12)), 'Buenas tardes');
  eq('18:59 → Buenas tardes', greetingFor(at(18, 59)), 'Buenas tardes');
  eq('19:00 → Buenas noches', greetingFor(at(19)), 'Buenas noches');
  eq('21:54 → Buenas noches', greetingFor(at(21, 54)), 'Buenas noches');
}

// ═════════════ formatMoney / formatNumber (lo que ya existía) ═════════════
console.log('formatMoney');
{
  eq('miles con coma', formatNumber(1234567.891), '1,234,567.89');
  eq('2 decimales en la tasa', formatNumber(7.64044, 2), '7.64');
  eq('USD con $', formatMoney(18, 'USD'), '$ 18.00');
  eq('negativo con signo', formatMoney(-50, 'Q', { decimals: 0 }), '-Q 50');
}

console.log(`\n${checks} comprobaciones, ${failures} fallos`);
if (failures > 0) process.exit(1);
