// Ayuda de una línea bajo el selector de cuenta (Agregar y el detalle de Movimientos): qué pasa con el
// movimiento según la cuenta elegida. Módulo PURO: de ./storage solo `import type`.
import type { Account } from './storage';
import { balanceModeOf } from './Balances';

/** Qué hace la cuenta elegida con el movimiento: tarjeta (ciclo), saldo automático u otra (solo ordena). */
export function accountHintText(acc: Account | undefined): string {
  if (!acc) return 'Sin cuenta, el movimiento no cambia ningún saldo.';
  if (acc.type === 'credit') {
    return 'Este gasto cuenta en el ciclo de la tarjeta (su «Ciclo abierto» y su estado). Las tarjetas no llevan saldo.';
  }
  if (balanceModeOf(acc) === 'auto') return 'Esta cuenta lleva su saldo automático: el movimiento lo suma o lo resta solo.';
  return 'Esta cuenta no lleva saldo automático: el movimiento solo queda ordenado en ella.';
}
