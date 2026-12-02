process.env.TZ = 'America/Guatemala';
// Pruebas del motor de parseo de SMS. Sin dependencias: se ejecuta con
//   npm run test:sms   →   sucrase-node scripts/sms-parser.test.ts
// (sucrase-node viene como dependencia transitiva de expo-constants). Si una
// actualización de Expo la quitara, alternativa sin tocar package.json:
//   npx --yes tsx scripts/sms-parser.test.ts

import {
  applyLearnedRule, buildExistingSmsIndex, buildSmsFingerprint, classifyBankSms, emptySmsStats, findPairedBankFeeIds,
  formatLocalDay, maskSmsForDiagnostics, planSmsImport, reviewImportedSms, SmsClassification,
} from '../services/BankSmsParser';
import { categorizeExpense, categorizeIncome, extractMerchantAndLocation } from '../services/Categorizer';
import { findMerchantRule, merchantKey, upsertMerchantRule } from '../services/MerchantRules';
import { findBrand, GT_BRANDS, GT_GATEWAYS, GT_PLACES, splitLocation, stripGateway } from '../services/GuatemalaBrands';
import { GT_AMBIGUOUS_PLACES } from '../services/GuatemalaBrands.data';
import { EXPENSE_CATEGORIES } from '../categories';
import type { Transaction } from '../services/storage';
import type { SmsCase } from './sms-corpus';

// El corpus calcula sus receivedAt al cargarse: debe cargarse DESPUÉS de fijar TZ.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const corpusMod = require('./sms-corpus') as typeof import('./sms-corpus');
const SMS_CORPUS: SmsCase[] = corpusMod.SMS_CORPUS;
const { R1_BODY, R4_BODY, R4C_BODY, R6_BODY, S24_BODY, S47_BODY, M1_BODY, B1_BODY, B5_BODY } = corpusMod;

/** Mensajes de un caso del corpus tal como los entrega SmsService. */
function msgOf(c: SmsCase): { body: string; address?: string; receivedAt?: number } {
  return { body: c.body, address: c.address, receivedAt: c.receivedAt };
}

let failures = 0;
let checks = 0;

function check(name: string, cond: boolean, detail?: string): void {
  checks++;
  if (!cond) {
    failures++;
    console.log(`FALLA  ${name}${detail ? '  →  ' + detail : ''}`);
  }
}

function hhmm(d: Date): string {
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

/** Cuerpo BAC mínimo con el comercio dado (el campo del comercio va antes de la ciudad). */
function visaBody(merchantField: string): string {
  return `PRF protege tu BAC VISA: compra Aprobada por Q 10.00 en ${merchantField}    GUATE el 01/10/26 10:00 +Info:https://g.bac.gt/SMS`;
}

function byId(id: string): SmsCase {
  const c = SMS_CORPUS.find(x => x.id === id);
  if (!c) throw new Error('caso no encontrado: ' + id);
  return c;
}

function classify(c: SmsCase): SmsClassification {
  return classifyBankSms({ body: c.body, address: c.address, receivedAt: c.receivedAt });
}

// ─────────────────────────────────────────────────────────────
// (a) corpus contra classifyBankSms  /  (g) misma tabla en otra zona horaria
// ─────────────────────────────────────────────────────────────
function runCorpus(label: string, print: boolean): void {
  if (print) console.log(`\n=== (a) Corpus (${label}) ===\nid | esperado | obtenido`);
  for (const c of SMS_CORPUS) {
    const r = classify(c);
    const e = c.expect;
    const problems: string[] = [];
    const cmp = (field: string, want: unknown, got: unknown) => {
      if (want !== undefined && want !== got) problems.push(`${field}: esperado ${String(want)}, obtenido ${String(got)}`);
    };
    cmp('accepted', e.accepted, r.accepted);
    cmp('kind', e.kind, r.kind);
    cmp('amount', e.amount, r.amount);
    cmp('currency', e.currency, r.currency);
    cmp('txType', e.txType, r.txType);
    cmp('category', e.category, r.category);
    cmp('merchant', e.merchant, r.merchant);
    cmp('location', e.location, r.location);
    cmp('bank', e.bank, r.bank);
    cmp('bankRef', e.bankRef, r.bankRef);
    cmp('dateSource', e.dateSource, r.dateSource);
    cmp('day', e.day, formatLocalDay(r.occurredAt));
    cmp('hhmm', e.hhmm, hhmm(r.occurredAt));
    cmp('installments', e.installments, r.installments);
    check(`[${label}] ${c.id}`, problems.length === 0, problems.join('; '));
    if (print) {
      const want = `${e.accepted ? 'OK' : 'NO'} ${e.kind}${e.amount !== undefined ? ' ' + e.amount : ''}${e.category ? ' ' + e.category : ''}${e.day ? ' ' + e.day : ''}${e.hhmm ? ' ' + e.hhmm : ''}`;
      const got = `${r.accepted ? 'OK' : 'NO'} ${r.kind}${r.amount !== null ? ' ' + r.amount : ''}${r.category ? ' ' + r.category : ''} ${formatLocalDay(r.occurredAt)} ${hhmm(r.occurredAt)} [${r.reason}]`;
      console.log(`${problems.length ? 'XX' : 'ok'} ${c.id.padEnd(4)} | ${want} | ${got}`);
    }
  }
}

check('TZ Guatemala activa', new Date(2026, 9, 5, 12, 0).getTimezoneOffset() === 360, String(new Date(2026, 9, 5, 12, 0).getTimezoneOffset()));
runCorpus('TZ=America/Guatemala', true);

// ─────────────────────────────────────────────────────────────
// (b) planSmsImport: dedupe por fingerprint, sin el bug del REF mensual
// ─────────────────────────────────────────────────────────────
console.log('\n=== (b) planSmsImport: REF repetido ===');
{
  const r4a = byId('R4a'), r4b = byId('R4b'), r4c = byId('R4c'), s47a = byId('S47a'), s47b = byId('S47b');
  const plan = planSmsImport([r4a, r4b, r4c, s47a].map(c => ({ body: c.body, address: c.address, receivedAt: c.receivedAt })),
    buildExistingSmsIndex([], [], []), []);
  check('(b) R4a+R4b+R4c+S47 → 3 importados', plan.stats.imported === 3, JSON.stringify(plan.stats));
  check('(b) R4a+R4b+R4c+S47 → 1 duplicado', plan.stats.duplicates === 1, JSON.stringify(plan.stats));
  check('(b) R4c (mismo REF, otro mes) NO es duplicado de R4a',
    plan.transactions.filter(t => t.description.includes('EEGSA')).length === 2);

  const plan2 = planSmsImport([s47a, s47b].map(c => ({ body: c.body, receivedAt: c.receivedAt })),
    buildExistingSmsIndex([], [], []), []);
  check('(b) S47 en días distintos → 2 importados, 0 duplicados',
    plan2.stats.imported === 2 && plan2.stats.duplicates === 0, JSON.stringify(plan2.stats));
  check('(b) fingerprints de S47 distintos',
    buildSmsFingerprint(S47_BODY, s47a.receivedAt) !== buildSmsFingerprint(S47_BODY, s47b.receivedAt));
  check('(b) R4_BODY / R4C_BODY fingerprints distintos',
    buildSmsFingerprint(R4_BODY, r4a.receivedAt) !== buildSmsFingerprint(R4C_BODY, r4c.receivedAt));
}

// ─────────────────────────────────────────────────────────────
// (c) compatibilidad con las transacciones legadas
// ─────────────────────────────────────────────────────────────
console.log('\n=== (c) Compatibilidad legada ===');
function legacyTx(id: string, body: string, rx: number, extra: Partial<Transaction> = {}): Transaction {
  return {
    id, amount: 220, category: 'other', date: new Date(rx).toISOString(), description: 'BAC · legado',
    type: 'expense', source: 'sms', currency: 'Q', originalSMS: body, bank: 'BAC', ...extra,
  };
}
{
  const rx = byId('R1').receivedAt as number;
  const old = legacyTx('sms_h_xxx', R1_BODY, rx);
  const plan = planSmsImport([{ body: R1_BODY, receivedAt: rx }], buildExistingSmsIndex([old], [], []), []);
  check('(c) R1 legado → 1 duplicado', plan.stats.duplicates === 1, JSON.stringify(plan.stats));
  check('(c) R1 legado → 0 importados', plan.stats.imported === 0 && plan.transactions.length === 0);

  // SMS legado sin hora en el texto (huella con el día de recepción)
  const rx47 = byId('S47a').receivedAt as number;
  const old47 = legacyTx('sms_h_yyy', S47_BODY, rx47, { amount: 50 });
  const plan47 = planSmsImport([{ body: S47_BODY, receivedAt: rx47 }], buildExistingSmsIndex([old47], [], []), []);
  check('(c) S47 legado (sin fecha en texto) → duplicado', plan47.stats.duplicates === 1, JSON.stringify(plan47.stats));

  // Visacuota legada (id sms_ref_/sms_h_, sin huella): se detecta por monto|cuotas|día
  const r2 = byId('R2');
  const inst = {
    id: 'sms_h_inst', accountId: '', name: 'Optica Alpi Store Peri', totalAmount: 2550, monthlyPayment: 255,
    totalInstallments: 10, paidInstallments: 0, startDate: new Date(r2.receivedAt as number).toISOString(),
    currency: 'Q' as const, category: 'other', isActive: true,
  };
  const planInst = planSmsImport([{ body: r2.body, receivedAt: r2.receivedAt }], buildExistingSmsIndex([], [inst], []), []);
  check('(c) visacuota legada → duplicado', planInst.stats.duplicates === 1 && planInst.stats.installments === 0, JSON.stringify(planInst.stats));
}

// ─────────────────────────────────────────────────────────────
// (d) dismissed
// ─────────────────────────────────────────────────────────────
console.log('\n=== (d) Descartados por el usuario ===');
{
  const c = byId('R7');
  const fp = buildSmsFingerprint(c.body, c.receivedAt);
  const plan = planSmsImport([{ body: c.body, receivedAt: c.receivedAt }], buildExistingSmsIndex([], [], [fp]), []);
  check('(d) fingerprint descartado → dismissedByUser 1', plan.stats.dismissedByUser === 1 && plan.stats.imported === 0, JSON.stringify(plan.stats));
  const plan2 = planSmsImport([{ body: c.body, receivedAt: c.receivedAt }], buildExistingSmsIndex([], [], ['sms_' + fp]), []);
  check('(d) id descartado → dismissedByUser 1', plan2.stats.dismissedByUser === 1, JSON.stringify(plan2.stats));
}

// ─────────────────────────────────────────────────────────────
// (e) invariante de stats sobre todo el corpus
// ─────────────────────────────────────────────────────────────
console.log('\n=== (e) Invariante de stats ===');
{
  const msgs = SMS_CORPUS.map(c => ({ body: c.body, address: c.address, receivedAt: c.receivedAt }));
  const plan = planSmsImport(msgs, buildExistingSmsIndex([], [], []), []);
  const s = plan.stats;
  const sum = s.imported + s.installments + s.duplicates + s.dismissedByUser + s.promos + s.otp + s.declined +
    s.info + s.notices + s.ownTransfers + s.untrusted + s.unparsed;
  check('(e) bankCandidates === suma de categorías', s.bankCandidates === sum, `${s.bankCandidates} vs ${sum} ${JSON.stringify(s)}`);
  check('(e) totalRead === corpus', s.totalRead === SMS_CORPUS.length);
  check('(e) neutral <= imported', s.neutral <= s.imported);
  check('(e) neutral = S23, S24, S40', s.neutral === 3, String(s.neutral));
  check('(e) notices = N1-N4', s.notices === 4, String(s.notices));
  // not_bank (no cuentan como candidatos): S42 y S43 + Tigo/ViX N5, N6, N7.
  check('(e) Tigo/ViX (N5-N7), S42 y S43 no cuentan como candidatos bancarios',
    s.bankCandidates === SMS_CORPUS.length - 5, `${s.bankCandidates} vs ${SMS_CORPUS.length - 5}`);
  check('(e) el corpus completo no deja SMS sin entender', s.unparsed === 0, String(s.unparsed));
  check('(e) emptySmsStats en cero', Object.values(emptySmsStats()).every(v => v === 0));
  console.log(JSON.stringify(s));
}

// ─────────────────────────────────────────────────────────────
// (f) reviewImportedSms
// ─────────────────────────────────────────────────────────────
console.log('\n=== (f) Revisión de lo ya importado ===');
{
  const r6 = legacyTx('sms_h_r6', R6_BODY, byId('R6').receivedAt as number, { amount: 15840, type: 'income', category: 'salary' });
  const items6 = reviewImportedSms([r6], new Set());
  check('(f) R6 legada como ingreso/Salario → remove', items6.length === 1 && items6[0].action === 'remove', JSON.stringify(items6.map(i => i.action)));
  check('(f) R6 reasonLabel', items6[0]?.reasonLabel === 'Oferta o publicidad del banco');
  check('(f) R6 en keptIds → sin propuesta', reviewImportedSms([r6], new Set([r6.id])).length === 0);

  const s24 = legacyTx('sms_h_s24', S24_BODY, byId('S24').receivedAt as number, { amount: 2000, type: 'income', category: 'salary' });
  const items24 = reviewImportedSms([s24], new Set());
  check('(f) S24 legada como income → fix con type transfer',
    items24.length === 1 && items24[0].action === 'fix' && items24[0].proposed?.type === 'transfer', JSON.stringify(items24[0]?.proposed));

  const r1 = byId('R1');
  const lateRx = r1.receivedAt as number;   // 05/10 02:10
  const r1tx = legacyTx('sms_h_r1', R1_BODY, lateRx, { category: 'food' });
  const items1 = reviewImportedSms([r1tx], new Set());
  const fixedDate = items1[0]?.proposed?.date ? new Date(items1[0].proposed.date) : null;
  check('(f) R1 con fecha de recepción 05/10 → fix con día 04/10',
    items1.length === 1 && items1[0].action === 'fix' && !!fixedDate && formatLocalDay(fixedDate) === '2026-10-04',
    JSON.stringify(items1[0]?.proposed));

  const okTx = legacyTx('sms_h_ok', R1_BODY, new Date(2026, 9, 4, 20, 54).getTime(), { category: 'food' });
  check('(f) R1 con fecha correcta → sin propuestas', reviewImportedSms([okTx], new Set()).length === 0);
}

// (f3) B1 del informe 2-dic: lo que la persona confirmó como transferencia no se revierte a gasto.
console.log('\n=== (f3) Revisión: transferencias confirmadas y tipo editado a mano ===');
{
  const b1 = byId('B1');
  const rx = b1.receivedAt as number;
  const base = legacyTx('sms_h_tif', B1_BODY, rx, { amount: 200, bank: 'BANRURAL', category: 'transfer' });
  const noTypeOrCat = (items: ReturnType<typeof reviewImportedSms>) =>
    items.every(i => i.action !== 'remove' && i.proposed?.type === undefined && i.proposed?.category === undefined);

  // (a) asignada con «¿A qué cuenta fue?»: type transfer + transferPrev + toAccountId.
  const assigned: Transaction = {
    ...base, type: 'transfer', category: 'transfer', toAccountId: 'acc_bac',
    transferPrev: { type: 'expense', category: 'transfer' },
  };
  const ia = reviewImportedSms([assigned], new Set());
  check('(f3a) transferencia asignada → sin proponer tipo ni categoría', noTypeOrCat(ia), JSON.stringify(ia.map(i => i.proposed)));

  // (b) la misma, emparejada (transferPairId).
  const paired: Transaction = { ...base, type: 'transfer', category: 'transfer', transferPairId: 'pair_1' };
  const ib = reviewImportedSms([paired], new Set());
  check('(f3b) transferencia emparejada → sin proponer tipo ni categoría', noTypeOrCat(ib), JSON.stringify(ib.map(i => i.proposed)));

  // (c) gasto con categoryEditedAt cuyo SMS se clasifica como ingreso: no se propone el tipo.
  const s19 = byId('S19');
  const edited = legacyTx('sms_h_s19', s19.body, s19.receivedAt ?? rx, {
    amount: 3250, bank: 'BANRURAL', type: 'expense', category: 'food', categoryEditedAt: new Date(rx).toISOString(),
  });
  const ic = reviewImportedSms([edited], new Set());
  check('(f3c) categoryEditedAt → sin proponer el tipo', ic.every(i => i.proposed?.type === undefined), JSON.stringify(ic.map(i => i.proposed)));

  // (d) controles: sin marcas, la revisión propone lo mismo que antes.
  const plainOther = { ...base, category: 'other' };
  const id1 = reviewImportedSms([plainOther], new Set());
  check('(f3d) B1 sin marcas como «other» → propone la categoría transfer',
    id1.length === 1 && id1[0].action === 'fix' && id1[0].proposed?.category === 'transfer', JSON.stringify(id1.map(i => i.proposed)));
  const plainEdited = { ...edited, categoryEditedAt: undefined };
  const id2 = reviewImportedSms([plainEdited], new Set());
  check('(f3d) S19 sin categoryEditedAt guardado como gasto → propone el tipo income',
    id2.length === 1 && id2[0].proposed?.type === 'income', JSON.stringify(id2.map(i => i.proposed)));
}

// ─────────────────────────────────────────────────────────────
// (b2) emparejamiento de comisiones
// ─────────────────────────────────────────────────────────────
console.log('\n=== (b2) Emparejamiento de comisiones ===');
{
  const b1 = byId('B1'), b5 = byId('B5');
  const plan = planSmsImport([b1, b5].map(msgOf), buildExistingSmsIndex([], [], []), []);
  const t1 = plan.transactions.find(t => t.originalSMS === B1_BODY);
  const t5 = plan.transactions.find(t => t.originalSMS === B5_BODY);
  check('(b2) B1 y B5 importados', plan.stats.imported === 2 && !!t1 && !!t5, JSON.stringify(plan.stats));
  check('(b2) B1 queda como transferencia', t1?.category === 'transfer', String(t1?.category));
  check('(b2) B5 (Q6 a 1 min de la transferencia) → bank_fees', t5?.category === 'bank_fees', String(t5?.category));
  check('(b2) B5 descripción "BANRURAL · Comisión bancaria"', t5?.description === 'BANRURAL · Comisión bancaria', String(t5?.description));
  check('(b2) B1 guarda merchant null (sin comercio)', t1?.merchant === undefined);

  // B5 sola: sin transferencia vecina sigue siendo un débito normal.
  const alone = planSmsImport([msgOf(b5)], buildExistingSmsIndex([], [], []), []);
  check('(b2) B5 sola → other', alone.transactions[0]?.category === 'other', String(alone.transactions[0]?.category));

  // B5 sola pero con la transferencia ya guardada (existingTxs) → bank_fees.
  const existing: Transaction[] = [{
    id: 'sms_prev_b1', amount: 200, category: 'transfer', date: new Date(b1.receivedAt as number).toISOString(),
    description: 'BANRURAL · Transferencia enviada', type: 'expense', source: 'sms', currency: 'Q', bank: 'BANRURAL',
    originalSMS: B1_BODY,
  }];
  const withExisting = planSmsImport([msgOf(b5)], buildExistingSmsIndex([], [], []), [], { existingTxs: existing });
  check('(b2) B5 + transferencia ya guardada → bank_fees', withExisting.transactions[0]?.category === 'bank_fees',
    String(withExisting.transactions[0]?.category));

  // Fuera de la ventana de 5 minutos no se empareja.
  const farB5 = { body: B5_BODY, receivedAt: (b5.receivedAt as number) + 10 * 60000 };
  const far = planSmsImport([msgOf(b1), farB5], buildExistingSmsIndex([], [], []), []);
  check('(b2) a 10 minutos de la transferencia → no se empareja',
    far.transactions.find(t => t.originalSMS === B5_BODY)?.category === 'other');

  // Otro banco no se empareja.
  const otherBank = findPairedBankFeeIds([
    { id: 'a', amount: 200, category: 'transfer', date: new Date(2026, 10, 3, 14, 20).toISOString(), description: '', type: 'expense', source: 'sms', currency: 'Q', bank: 'BAC' },
    { id: 'b', amount: 6, category: 'other', date: new Date(2026, 10, 3, 14, 21).toISOString(), description: '', type: 'expense', source: 'sms', currency: 'Q', bank: 'BANRURAL' },
  ]);
  check('(b2) bancos distintos → sin emparejar', otherBank.size === 0);
  // Una compra grande no es comisión aunque esté al lado de una transferencia.
  const bigPurchase = findPairedBankFeeIds([
    { id: 'a', amount: 200, category: 'transfer', date: new Date(2026, 10, 3, 14, 20).toISOString(), description: '', type: 'expense', source: 'sms', currency: 'Q', bank: 'BANRURAL' },
    { id: 'b', amount: 60, category: 'other', date: new Date(2026, 10, 3, 14, 21).toISOString(), description: '', type: 'expense', source: 'sms', currency: 'Q', bank: 'BANRURAL' },
  ]);
  check('(b2) monto > Q10 → no es comisión', bigPurchase.size === 0);
}

// ─────────────────────────────────────────────────────────────
// (b3) unrecognized (buzón de sin clasificar)
// ─────────────────────────────────────────────────────────────
console.log('\n=== (b3) SMS sin clasificar ===');
{
  const unparsedMsg = { body: 'BANRURAL: Movimiento Q.30.00 cuenta ****5678', receivedAt: new Date(2026, 10, 4, 9, 0).getTime() };
  const msgs = [unparsedMsg, msgOf(byId('N1')), msgOf(byId('N2')), msgOf(byId('P1')), msgOf(byId('N5'))];
  const plan = planSmsImport(msgs, buildExistingSmsIndex([], [], []), []);
  check('(b3) 1 unparsed → 1 en unrecognized', plan.unrecognized.length === 1 && plan.stats.unparsed === 1, JSON.stringify(plan.stats));
  const u = plan.unrecognized[0];
  check('(b3) unrecognized: monto 30', u?.amount === 30, String(u?.amount));
  check('(b3) unrecognized: banco BANRURAL y moneda Q', u?.bank === 'BANRURAL' && u?.currency === 'Q');
  check('(b3) unrecognized: cuerpo, motivo y tipo sugerido', u?.body === unparsedMsg.body && u?.reason === 'no_match' && u?.suggestedType === 'expense',
    `${u?.reason} ${u?.suggestedType}`);
  check('(b3) unrecognized: huella y fecha ISO', !!u?.fingerprint && u?.fingerprint === buildSmsFingerprint(unparsedMsg.body, unparsedMsg.receivedAt) &&
    !isNaN(Date.parse(u?.occurredAt ?? '')));
  check('(b3) los avisos (notices) NO van al buzón', plan.stats.notices === 2 && !plan.unrecognized.some(i => /apple pay/i.test(i.body)));
  check('(b3) promos y no-bancarios NO van al buzón', plan.stats.promos === 1 && plan.unrecognized.length === 1);
  check('(b3) sin monto → suggestedType null', (() => {
    const p2 = planSmsImport([{ body: 'BANRURAL: tu cuenta tiene novedades', receivedAt: unparsedMsg.receivedAt }],
      buildExistingSmsIndex([], [], []), []);
    return p2.unrecognized.length === 1 && p2.unrecognized[0].suggestedType === null && p2.unrecognized[0].amount === null;
  })());

  // Tope de 200
  const many = Array.from({ length: 250 }, (_v, i) => ({
    body: `BANRURAL: Movimiento Q.${30 + i}.00 cuenta ****5678`, receivedAt: unparsedMsg.receivedAt,
  }));
  const planMany = planSmsImport(many, buildExistingSmsIndex([], [], []), []);
  check('(b3) tope de 200 en unrecognized', planMany.unrecognized.length === 200 && planMany.stats.unparsed === 250,
    `${planMany.unrecognized.length} / ${planMany.stats.unparsed}`);
}

// ─────────────────────────────────────────────────────────────
// (h) aprendizaje por comercio
// ─────────────────────────────────────────────────────────────
console.log('\n=== (h) Aprendizaje por comercio ===');
{
  check('(h) merchantKey("Gourmelt Zona 11") === gourmelt', merchantKey('Gourmelt Zona 11') === 'gourmelt', String(merchantKey('Gourmelt Zona 11')));
  // DESVÍO: services/MerchantRules.ts (Paso 0) incluye 'restauran' en GENERIC_KEYS, así que da null (el plan decía 'restauran').
  check('(h) merchantKey("Paggo App Restauran") → null (clave genérica)', merchantKey('Paggo App Restauran') === null,
    String(merchantKey('Paggo App Restauran')));
  check('(h) merchantKey("Paggo App Ferreteria El") === ferreteria el', merchantKey('Paggo App Ferreteria El') === 'ferreteria el',
    String(merchantKey('Paggo App Ferreteria El')));
  check('(h) merchantKey("Pago") === null', merchantKey('Pago') === null);
  check('(h) merchantKey(null) === null', merchantKey(null) === null);
  check('(h) merchantKey("Super 24 #12 Mixco") === super 24 (marca del catálogo: el 24 ya no se pierde)', merchantKey('Super 24 #12 Mixco') === 'super 24',
    String(merchantKey('Super 24 #12 Mixco')));
  check('(h) merchantKey usa el nombre canónico de la marca (sin lugar ni ciudad)', merchantKey('Pollo Campero Majadas Guatemala') === 'pollo campero', String(merchantKey('Pollo Campero Majadas Guatemala')));

  const iso = new Date(2026, 10, 5, 12, 0).toISOString();
  const rules = upsertMerchantRule([], 'La Trama', 'entertainment', iso);
  check('(h) upsert crea 1 regla con clave la trama', rules.length === 1 && rules[0].key === 'la trama' && rules[0].hits === 1);
  const rules2 = upsertMerchantRule(rules, 'LA TRAMA', 'shopping', iso);
  check('(h) upsert misma clave reemplaza (la última gana) y suma hits',
    rules2.length === 1 && rules2[0].category === 'shopping' && rules2[0].hits === 2);
  check('(h) upsert con clave genérica es no-op', upsertMerchantRule([], 'Pago', 'food', iso).length === 0);

  const m1 = byId('M1'), m2 = byId('M2');
  const plan = planSmsImport([msgOf(m1)], buildExistingSmsIndex([], [], []), [], { merchantRules: rules });
  check('(h) con regla aprendida M1 → entertainment', plan.transactions[0]?.category === 'entertainment', String(plan.transactions[0]?.category));
  check('(h) M1 guarda merchant "La Trama"', plan.transactions[0]?.merchant === 'La Trama', String(plan.transactions[0]?.merchant));
  const planNo = planSmsImport([msgOf(m1)], buildExistingSmsIndex([], [], []), []);
  check('(h) sin regla aprendida M1 sigue en su categoría de marca (restaurant)', planNo.transactions[0]?.category === 'restaurant');
  const plan2 = planSmsImport([msgOf(m2)], buildExistingSmsIndex([], [], []), [], { merchantRules: rules });
  check('(h) la regla de La Trama no afecta a M2 (Gourmelt)', plan2.transactions[0]?.category === 'restaurant', String(plan2.transactions[0]?.category));

  const cM1 = classify(m1);
  check('(h) applyLearnedRule marca la razón |learned', applyLearnedRule(cM1, rules).reason.endsWith('|learned'));
  check('(h) applyLearnedRule sin reglas devuelve la misma clasificación', applyLearnedRule(cM1, undefined) === cM1 && applyLearnedRule(cM1, []) === cM1);
  const rulesFee = upsertMerchantRule([], 'Plaza Atanasio Tzul', 'shopping', iso);
  const cB2 = classify(byId('B2'));
  check('(h) no se aprende sobre comisiones (bank_fee)', applyLearnedRule(cB2, rulesFee).category === 'bank_fees');
  const cB1 = classify(byId('B1'));
  check('(h) no se aprende sobre transferencias', applyLearnedRule(cB1, rulesFee) === cB1);

  // findMerchantRule: gana la clave más larga; coincide por prefijo de tokens
  const r1 = upsertMerchantRule([], 'Pollo', 'food', iso);
  const r2 = upsertMerchantRule(r1, 'Pollo Campero', 'entertainment', iso);
  check('(h) findMerchantRule prefiere la clave más larga',
    findMerchantRule(r2, 'Pollo Campero Zona 10')?.category === 'entertainment');
  check('(h) findMerchantRule cae a la clave corta si no hay la larga', findMerchantRule(r2, 'Pollo Brujo')?.category === 'food');
  check('(h) findMerchantRule no coincide con prefijo parcial de palabra', findMerchantRule(r1, 'Pollos Hermanos') === null);
  check('(h) findMerchantRule sin reglas → null', findMerchantRule([], 'Pollo') === null && findMerchantRule(undefined, 'Pollo') === null);
}

// ─────────────────────────────────────────────────────────────
// (f2) revisión: categorías, transferencias y comisiones
// ─────────────────────────────────────────────────────────────
console.log('\n=== (f2) Revisión de categorías ===');
{
  const b1c = byId('B1'), b5c = byId('B5'), m1c = byId('M1');
  const b1tx = (extra: Partial<Transaction> = {}) => legacyTx('sms_h_b1', B1_BODY, b1c.receivedAt as number,
    { amount: 200, bank: 'BANRURAL', description: 'BANRURAL · Débito de cuenta', category: 'other', ...extra });
  const b5tx = (extra: Partial<Transaction> = {}) => legacyTx('sms_h_b5', B5_BODY, b5c.receivedAt as number,
    { amount: 6, bank: 'BANRURAL', description: 'BANRURAL · Débito en Agencia Central', category: 'other', ...extra });
  const m1tx = (extra: Partial<Transaction> = {}) => legacyTx('sms_h_m1', M1_BODY, m1c.receivedAt as number,
    { amount: 375, bank: 'BAC', description: 'BAC · Compra en La Trama', category: 'other', ...extra });

  const iB1 = reviewImportedSms([b1tx()], new Set());
  check('(f2) B1 legada other → fix con category transfer',
    iB1.length === 1 && iB1[0].action === 'fix' && iB1[0].proposed?.category === 'transfer', JSON.stringify(iB1[0]?.proposed));
  check('(f2) B1 → descripción "BANRURAL · Transferencia enviada"', iB1[0]?.proposed?.description === 'BANRURAL · Transferencia enviada');
  check('(f2) B1 → etiqueta "Es una transferencia"', iB1[0]?.reasonLabel === 'Es una transferencia', String(iB1[0]?.reasonLabel));
  check('(f2) B1 no cambia el tipo (sigue gasto)', iB1[0]?.proposed?.type === undefined);

  check('(f2) B1 con categoryEditedAt → sin propuesta',
    reviewImportedSms([b1tx({ categoryEditedAt: new Date().toISOString() })], new Set()).length === 0);
  check('(f2) M1 con shopping (no es other) → sin propuesta',
    reviewImportedSms([m1tx({ category: 'shopping' })], new Set()).length === 0);
  const iM1 = reviewImportedSms([m1tx()], new Set());
  check('(f2) M1 con other → propuesta restaurant', iM1.length === 1 && iM1[0].proposed?.category === 'restaurant', JSON.stringify(iM1[0]?.proposed));
  check('(f2) M1 → etiqueta "Categoría sugerida"', iM1[0]?.reasonLabel === 'Categoría sugerida', String(iM1[0]?.reasonLabel));
  check('(f2) M1 ya en restaurant → sin propuesta (sin cambios cosméticos)',
    reviewImportedSms([m1tx({ category: 'restaurant', description: 'otra descripcion' })], new Set()).length === 0);

  const pair = reviewImportedSms([b1tx(), b5tx()], new Set());
  const iB5 = pair.find(i => i.txId === 'sms_h_b5');
  check('(f2) B1+B5 legadas other → B5 propuesta bank_fees', iB5?.action === 'fix' && iB5.proposed?.category === 'bank_fees', JSON.stringify(iB5?.proposed));
  check('(f2) B5 descripción "BANRURAL · Comisión bancaria"', iB5?.proposed?.description === 'BANRURAL · Comisión bancaria');
  check('(f2) B5 etiqueta "Comisión bancaria"', iB5?.reasonLabel === 'Comisión bancaria', String(iB5?.reasonLabel));
  check('(f2) B1+B5 → 2 propuestas', pair.length === 2, String(pair.length));
  check('(f2) B5 en keptIds → sin propuesta de B5',
    !reviewImportedSms([b1tx(), b5tx()], new Set(['sms_h_b5'])).some(i => i.txId === 'sms_h_b5'));
  check('(f2) B5 ya bank_fees → sin propuesta', reviewImportedSms([b1tx({ category: 'transfer' }), b5tx({ category: 'bank_fees', description: 'BANRURAL · Comisión bancaria' })], new Set()).length === 0);

  // Regla aprendida: propone aunque la categoría actual no sea 'other'.
  const rules = upsertMerchantRule([], 'La Trama', 'entertainment', new Date(2026, 10, 5).toISOString());
  const iLearned = reviewImportedSms([m1tx({ category: 'food' })], new Set(), { merchantRules: rules });
  check('(f2) regla aprendida → propone entertainment', iLearned.length === 1 && iLearned[0].proposed?.category === 'entertainment', JSON.stringify(iLearned[0]?.proposed));
  check('(f2) regla aprendida → etiqueta "Según lo que le enseñaste a la app"', iLearned[0]?.reasonLabel === 'Según lo que le enseñaste a la app', String(iLearned[0]?.reasonLabel));
  check('(f2) regla aprendida respeta categoryEditedAt',
    reviewImportedSms([m1tx({ category: 'food', categoryEditedAt: new Date().toISOString() })], new Set(), { merchantRules: rules }).length === 0);

  // Descripción: solo se propone junto a otro cambio sustantivo (no hay avalancha cosmética).
  const b2c = byId('B2');
  const dirtyTx = (category: string) => legacyTx('sms_h_b2', b2c.body, b2c.receivedAt as number,
    { amount: 5, bank: 'BANRURAL', category, description: 'BANRURAL · Débito en Plaza Atanasio Tzul,' });
  const dirty = reviewImportedSms([dirtyTx('other')], new Set());
  check('(f2) B2 legada other → bank_fees con descripción limpia',
    dirty.length === 1 && dirty[0].proposed?.category === 'bank_fees' && dirty[0].proposed?.description === 'BANRURAL · Comisión bancaria',
    JSON.stringify(dirty[0]?.proposed));
  check('(f2) solo la descripción distinta (categoría ya correcta) → sin propuesta',
    reviewImportedSms([dirtyTx('bank_fees')], new Set()).length === 0);
  check('(f2) M1 legada food con otra descripción pero sin cambios sustantivos → sin propuesta',
    reviewImportedSms([m1tx({ category: 'food', description: 'BAC · Compra en La Trama,' })], new Set()).length === 0);

  // Depósito legado: other → transfer_in
  const b4 = byId('B4');
  const iB4 = reviewImportedSms([legacyTx('sms_h_b4', b4.body, b4.receivedAt as number,
    { amount: 515, bank: 'BANRURAL', type: 'income', category: 'other', description: 'BANRURAL · Depósito recibido' })], new Set());
  check('(f2) B4 legada como depósito other → transfer_in', iB4.length === 1 && iB4[0].proposed?.category === 'transfer_in' && iB4[0].proposed?.description === 'BANRURAL · Transferencia recibida',
    JSON.stringify(iB4[0]?.proposed));

  // Ingreso que el usuario ya marcó como Salario a mano: no se le propone volver a Transferencia
  const salaryTx = (extra: Partial<Transaction> = {}) => legacyTx('sms_h_sal', b4.body, b4.receivedAt as number,
    { amount: 515, bank: 'BANRURAL', type: 'income', category: 'salary', description: 'BANRURAL · Transferencia recibida', ...extra });
  check('(f2) Salario sin edición manual → se sigue proponiendo (comportamiento previo)',
    reviewImportedSms([salaryTx()], new Set()).length === 1);
  check('(f2) Salario con categoryEditedAt → sin propuesta',
    reviewImportedSms([salaryTx({ categoryEditedAt: new Date().toISOString() })], new Set()).length === 0);

  // Los avisos ya importados por error se proponen para quitar
  const n2 = byId('N2');
  const iN2 = reviewImportedSms([legacyTx('sms_h_n2', n2.body, n2.receivedAt as number, { amount: 1 })], new Set());
  check('(f2) aviso legado (Apple Pay) → remove con etiqueta de aviso',
    iN2.length === 1 && iN2[0].action === 'remove' && iN2[0].reasonLabel === 'Aviso informativo del banco (sin movimiento)', JSON.stringify(iN2.map(i => i.reasonLabel)));
}

// ─────────────────────────────────────────────────────────────
// Máscara de diagnóstico
// ─────────────────────────────────────────────────────────────
console.log('\n=== Máscara ===');
{
  const m = maskSmsForDiagnostics('tarjeta **5031 cuenta 123456789');
  check('máscara oculta **5031 y 123456789', !m.includes('5031') && !m.includes('123456789'), m);
  check('máscara oculta ****1234', !maskSmsForDiagnostics('Cuenta ****1234 debitada').includes('1234'));
  check('máscara oculta xx1234', !maskSmsForDiagnostics('tarjeta xx1234 aprobada').includes('1234'));
  check('máscara conserva el monto', maskSmsForDiagnostics('compra por Q 220.00 en ****1234').includes('Q 220.00'));
  const t = maskSmsForDiagnostics(R6_BODY);
  check('máscara conserva el comportamiento previo (NOMBRE y enlace /t/)', t.startsWith('NOMBRE,') && !t.includes('mLrnNl'), t);
}

// ─────────────────────────────────────────────────────────────
// Categorizer: unidades puntuales
// ─────────────────────────────────────────────────────────────
console.log('\n=== Categorizer ===');
{
  check('Categorizer "Estacion de Servicio J" → fuel', categorizeExpense('Estacion de Servicio J', null, '') === 'fuel');
  for (const fuelName of ['EST. DE SERV. MAJADAS', 'EST DE SERV EL CAMINO', 'Est. de Serv.', 'Est. Servicio', 'Est Serv', 'ESTACION SERV. LA ESPERANZA',
    'Estación de Servicio', 'Estacion Serv.', 'E/S SHELL ZONA 10', 'Gas. Shell', 'Gasolinera', 'Gasolineras', 'GASOLINERA SHELL',
    'SERVICENTRO LAS AMERICAS', 'Combustibles', 'Texaco', 'Puma Energy', 'Uno Zona 4', 'Esso', 'Delta Zona 4', 'Total Zona 10',
    'Chevron', 'Petrolera del Sur', 'Redipsa', 'Zeta Gas']) {
    check(`Categorizer "${fuelName}" → fuel`, categorizeExpense(fuelName, 'Guatemala', '') === 'fuel', categorizeExpense(fuelName, 'Guatemala', ''));
  }
  check('Categorizer "Estacionamiento Centro" → transport (no fuel)', categorizeExpense('ESTACIONAMIENTO CENTRO', 'Guatemala', '') === 'transport');
  check('Categorizer "Servicio de Internet Claro" → internet (no fuel)', categorizeExpense('SERVICIO DE INTERNET CLARO', 'Guatemala', '') === 'internet');
  check('Categorizer "Estacion Central Mall" → other (no fuel)', categorizeExpense('ESTACION CENTRAL MALL', 'Guatemala', '') === 'other');
  check('Categorizer "Pacaya" sigue other', categorizeExpense('PACAYA', null, '') === 'other');
  check('Categorizer "Delta Airlines" no es fuel', categorizeExpense('Delta Airlines', null, '') !== 'fuel');
  check('Categorizer "Total Play" no es fuel', categorizeExpense('Total Play', null, '') !== 'fuel');
  check('Categorizer "Parqueos" → transport', categorizeExpense('Parqueos', null, '') === 'transport');
  check('Categorizer "Paggo App Restauran" → restaurant', categorizeExpense('Paggo App Restauran', null, '') === 'restaurant');
  check('Categorizer "Soluciones Tecnologica" → tech', categorizeExpense('Soluciones Tecnologica', 'Guatemala', '') === 'tech');
  check('Categorizer "Suma" (inicio del comercio) → groceries', categorizeExpense('Suma', 'Guatemala', '') === 'groceries');
  check('Categorizer "Pacaya Tours" → other (no es paca)', categorizeExpense('Pacaya Tours', 'Escuintla', '') === 'other');
  check('Categorizer "Farmacia Batres" + ciudad San Martin → pharmacy (merchantStart no mira la ubicación)',
    categorizeExpense('Farmacia Batres', 'San Martin', '') === 'pharmacy');
  check('Categorizer "Hotel San Martin" → travel', categorizeExpense('Hotel San Martin', 'Antigua', '') === 'travel');
  check('Categorizer "San Martin" solo → restaurant (decisión del usuario)', categorizeExpense('San Martin', 'Guatemala', '') === 'restaurant');
  check('Categorizer "Consumax Tienda" → shopping', categorizeExpense('Consumax Tienda', 'Guatemala', '') === 'shopping');
  check('Categorizer "Apple Store Oakland" → other', categorizeExpense('Apple Store Oakland', null, '') === 'other');
  check('Categorizer "Anthropic Claude Sub" → subscriptions', categorizeExpense('Anthropic Claude Sub', 'San Francisco', '') === 'subscriptions');
  check('Categorizer "La Megapaca Montserrat" → clothes (antes que shopping)', categorizeExpense('La Megapaca Montserrat', 'Guatemala', '') === 'clothes');
  check('Categorizer "Click Computacion" → tech', categorizeExpense('Click Computacion', null, '') === 'tech');
  check('Categorizer "Clickstream" no es tech por merchantStart', categorizeExpense('Clickstream Co', null, '') !== 'tech');
  check('Categorizer merchantStart no aplica sin comercio', categorizeExpense(null, null, 'suma san martin') === 'other');
  const mB2 = extractMerchantAndLocation(byId('B2').body);
  check('extract: coma final fuera ("Plaza Atanasio Tzul")', mB2.merchant === 'Plaza Atanasio Tzul', String(mB2.merchant));
  const mM5 = extractMerchantAndLocation(byId('M5').body);
  check('extract: marca canónica sin la inicial truncada ("Estación de Servicio")', mM5.merchant === 'Estación de Servicio', String(mM5.merchant));
  check('extract: conectores en minúscula ("Tienda de la Esquina")',
    extractMerchantAndLocation(visaBody('TIENDA DE LA ESQUINA')).merchant === 'Tienda de la Esquina');
  const mM1 = extractMerchantAndLocation(M1_BODY);
  check('extract: el primer token conserva mayúscula ("La Trama")', mM1.merchant === 'La Trama' && mM1.location === 'Guatemala', `${mM1.merchant} / ${mM1.location}`);
  check('extract: "El Marinero Miraflores" → nombre con mayúscula inicial y lugar aparte',
    extractMerchantAndLocation(byId('M3').body).merchant === 'El Marinero' && extractMerchantAndLocation(byId('M3').body).location === 'Miraflores');
  check('extract: ubicación sin puntuación final',
    extractMerchantAndLocation('PRF protege tu BAC VISA: compra Aprobada por Q 5.00 en TIENDA X    ZONA 1, el 01/10/26 10:00').location === 'Zona 1');
  const m = extractMerchantAndLocation(R1_BODY);
  check('Categorizer R1 merchant', m.merchant === "Castor's Pizza Kalu", String(m.merchant));
  check('Categorizer R1 location', m.location === 'Guatemala', String(m.location));
  check('categorizeIncome sin pistas → other', categorizeIncome('deposito en efectivo', 'deposit') === 'other');
  check('categorizeIncome planilla → salary', categorizeIncome('pago de planilla', 'payroll') === 'salary');
  check('categorizeExpense "uno" solo en comercio', categorizeExpense(null, null, 'compra uno cualquiera') === 'other');
  check('categorizeExpense banca por internet no es internet', categorizeExpense(null, null, 'pago por internet') === 'other');
}

// ─────────────────────────────────────────────────────────────
// GuatemalaBrands + nombre sin ubicación + categorías de comida
// ─────────────────────────────────────────────────────────────
console.log('\n=== GuatemalaBrands ===');
{
  // findBrand: prefijo de palabras completas, abreviaturas, "'s" y espacios
  check('findBrand "san martin majadas" → San Martín', findBrand('san martin majadas')?.name === 'San Martín');
  check('findBrand "mcdonalds utatlan" → McDonald\'s', findBrand('mcdonalds utatlan')?.name === "McDonald's");
  check('findBrand "mcdonald\'s" y "mc donalds" → McDonald\'s',
    findBrand("mcdonald's")?.name === "McDonald's" && findBrand('mc donalds')?.name === "McDonald's");
  check('findBrand "carl\'s jr" y "carls jr" → Carl\'s Jr', findBrand("carl's jr")?.name === "Carl's Jr" && findBrand('carls jr')?.name === "Carl's Jr");
  check('findBrand "super24" y "super 24 #12" → Súper 24', findBrand('super24')?.name === 'Súper 24' && findBrand('super 24 #12 mixco')?.name === 'Súper 24');
  check('findBrand "est. de serv. majadas" → Estación de Servicio', findBrand('est. de serv. majadas')?.name === 'Estación de Servicio');
  check('findBrand el alias más largo gana ("uber eats" no es Uber)', findBrand('uber eats')?.name === 'Uber Eats' && findBrand('uber trip')?.name === 'Uber');
  check('findBrand solo por PREFIJO ("hotel san martin" no es San Martín)', findBrand('hotel san martin') === null);
  check('findBrand palabras completas ("pacaya", "unos tacos" no coinciden)', findBrand('pacaya tours') === null && findBrand('unos tacos') === null);
  check('findBrand marca ambigua con nombre distinto no se traga el nombre ("Parma Pizzeria Italiana")', findBrand('parma pizzeria italiana') === null);
  check('findBrand desconocido → null', findBrand('tienda dona marta') === null);
  check('findBrand "apple store oakland" → null (Apple no es una marca del catálogo)', findBrand('apple store oakland') === null);

  // splitLocation
  const sl = (s: string) => JSON.stringify(splitLocation(s));
  check('splitLocation "Tienda Doña Marta Zona 7"', sl('Tienda Doña Marta Zona 7') === '{"name":"Tienda Doña Marta","location":"Zona 7"}', sl('Tienda Doña Marta Zona 7'));
  check('splitLocation "Ferreteria El Sol Z10" → Zona 10', sl('Ferreteria El Sol Z10') === '{"name":"Ferreteria El Sol","location":"Zona 10"}', sl('Ferreteria El Sol Z10'));
  check('splitLocation lugar al final ("Libreria Nueva Miraflores")', sl('Libreria Nueva Miraflores') === '{"name":"Libreria Nueva","location":"Miraflores"}', sl('Libreria Nueva Miraflores'));
  check('splitLocation lugar de varias palabras ("Ferreteria Lopez Villa Nueva")', sl('Ferreteria Lopez Villa Nueva') === '{"name":"Ferreteria Lopez","location":"Villa Nueva"}', sl('Ferreteria Lopez Villa Nueva'));
  check('splitLocation sin ubicación no cambia nada', sl("Castor's Pizza Kalu") === '{"name":"Castor\'s Pizza Kalu","location":null}', sl("Castor's Pizza Kalu"));
  check('splitLocation nunca vacía el nombre ("Zona 7", "Majadas")', splitLocation('Zona 7').name === 'Zona 7' && splitLocation('Majadas').name === 'Majadas');
  check('splitLocation no deja el nombre en 1 letra ("X Majadas")', splitLocation('X Majadas').name === 'X Majadas' && splitLocation('X Majadas').location === null);
  check('splitLocation lugar ambiguo solo ("Aranda") no se vacía', splitLocation('Aranda').name === 'Aranda' && splitLocation('Aranda').location === null);
  check('splitLocation ambiguo sin token de marca antes ("Tienda Aranda", "Majadas Aranda") se queda',
    splitLocation('Tienda Aranda').location === null && splitLocation('Majadas Aranda').location === null);
  check('splitLocation ambiguo con marca antes ("Ferreteria Lopez Aranda") sí es lugar', splitLocation('Ferreteria Lopez Aranda').location === 'Aranda');
  check('splitLocation "Plaza Atanasio Tzul" se queda entero (el lugar ES el nombre)', splitLocation('Plaza Atanasio Tzul').location === null);

  // stripGateway
  check('stripGateway "Paggo App Restauran" → Restauran', stripGateway('Paggo App Restauran').name === 'Restauran' && stripGateway('Paggo App Restauran').gateway === 'Paggo App');
  check('stripGateway "PayPal Spotify" → Spotify', stripGateway('PayPal Spotify').name === 'Spotify');
  check('stripGateway solo la pasarela no se vacía', stripGateway('Paggo').name === 'Paggo' && stripGateway('Paggo').gateway === null);
  check('stripGateway sin pasarela no cambia', stripGateway('Pizza Hut').name === 'Pizza Hut' && stripGateway('Pizza Hut').gateway === null);
  check('GT_GATEWAYS incluye Paggo, PayPal, Stripe y Square', ['Paggo', 'PayPal', 'Stripe', 'Square'].every(g => GT_GATEWAYS.includes(g)));
  check('GT_PLACES incluye Majadas, Aranda y Atanasio Tzul', ['Majadas', 'Aranda', 'Atanasio Tzul'].every(p => GT_PLACES.includes(p)));

  // Comercios del corpus: mismo comercio en distintas sucursales → misma clave de aprendizaje
  const cM23 = classify(byId('M23')), cM24 = classify(byId('M24'));
  check('San Martín Majadas / Aranda → mismo merchant', cM23.merchant === 'San Martín' && cM24.merchant === 'San Martín');
  check('San Martín Majadas / Aranda → misma merchantKey "san martin"',
    merchantKey(cM23.merchant) === 'san martin' && merchantKey(cM24.merchant) === 'san martin',
    `${merchantKey(cM23.merchant)} / ${merchantKey(cM24.merchant)}`);
  check('merchantKey también iguala el nombre crudo ("San Martin Majadas" === "San Martin Aranda")',
    merchantKey('San Martin Majadas') === merchantKey('San Martin Aranda') && merchantKey('San Martin Aranda') === 'san martin');
  check('descripción sin ubicación ("BAC · Compra en San Martín")', cM23.description === 'BAC · Compra en San Martín', String(cM23.description));
  const cM25 = classify(byId('M25'));
  check('descripción "BAC · Compra en McDonald\'s"', cM25.description === "BAC · Compra en McDonald's", String(cM25.description));
  const cM15 = classify(byId('M15'));
  check('Paggo App Restauran: comercio sin "Paggo" y categoría restaurant', !/paggo/i.test(cM15.merchant ?? '') && cM15.category === 'restaurant', `${cM15.merchant} / ${cM15.category}`);
  const cF5 = classify(byId('F5'));
  check('Paggo App Ferreteria El: comercio sin "Paggo"', cF5.merchant === 'Ferreteria el', String(cF5.merchant));
  const cM30 = classify(byId('M30'));
  check('Tienda Doña Marta Zona 7 (desconocido): nombre sin "Zona 7"', cM30.merchant === 'Tienda Doña Marta' && cM30.location === 'Zona 7' && !/zona/i.test(cM30.description ?? ''),
    `${cM30.merchant} / ${cM30.location} / ${cM30.description}`);

  // El motor guarda merchant y location por separado en la Transaction
  const planBrands = planSmsImport([msgOf(byId('M14')), msgOf(byId('M23'))], buildExistingSmsIndex([], [], []), []);
  const txCarls = planBrands.transactions.find(t => t.merchant === "Carl's Jr");
  check('Transaction: merchant "Carl\'s Jr" y location "Zona 10"', txCarls?.location === 'Zona 10' && txCarls?.description === "BAC · Compra en Carl's Jr",
    JSON.stringify(txCarls && { m: txCarls.merchant, l: txCarls.location, d: txCarls.description }));

  // La regla aprendida del usuario sigue ganando sobre la categoría de la marca
  const learnedSm = upsertMerchantRule([], 'San Martin Aranda', 'shopping', new Date(2026, 10, 5).toISOString());
  check('regla aprendida gana sobre la marca (San Martín → shopping)',
    applyLearnedRule(cM23, learnedSm).category === 'shopping' && applyLearnedRule(cM24, learnedSm).category === 'shopping');
}

console.log('\n=== Categorías de comida (Restaurantes / Supermercado / Comida) ===');
{
  const cat = (m: string) => categorizeExpense(m, 'Guatemala', '');
  for (const n of ['Pollo Campero', "McDonald's", 'Burger King', "Carl's Jr", 'Starbucks', 'Cafeteria X', 'Restaurante El Sol', 'Pupuseria Doña Ana',
    'Uber Eats', 'Pedidos Ya', 'Rappi', 'Pizza Hut', 'Sushi Itto', 'La Trama', 'Parma', 'San Martin']) {
    check(`categoría "${n}" → restaurant`, cat(n) === 'restaurant', cat(n));
  }
  for (const n of ['Panaderia La Espiga', 'Pasteleria Suiza', 'Mercado Central', 'Tienda Doña Marta', 'Tiendita La Esquina']) {
    check(`categoría "${n}" → food`, cat(n) === 'food', cat(n));
  }
  for (const n of ['Super 24 #12 Mixco', 'Walmart', 'Paiz', 'La Torre', 'Maxi Despensa', 'Suma']) {
    check(`categoría "${n}" → groceries`, cat(n) === 'groceries', cat(n));
  }
  check('categoría "Mercado Libre" → shopping (no es un mercado)', cat('Mercado Libre') === 'shopping', cat('Mercado Libre'));
  check('categoría "Hotel San Martin" sigue en travel', cat('Hotel San Martin') === 'travel');
  check('Tienda genérica sigue en shopping ("Consumax Tienda")', cat('Consumax Tienda') === 'shopping');
  check('combustible y transporte no se mezclan ("Shell" fuel, "Uber" transport)', cat('Shell') === 'fuel' && cat('Uber') === 'transport');
  // Categoría de la marca (no solo reglas): vía classifyBankSms
  check('SMS "Pollo Campero Z10" → restaurant por marca', classify(byId('M26')).category === 'restaurant');
  check('SMS "Super 24 #12 Mixco" → groceries por marca', classify(byId('S2')).category === 'groceries');
  check('SMS "Panaderia La Espiga" → food', classify(byId('M28')).category === 'food');
  check('SMS "Cafeteria X" → restaurant', classify(byId('M29')).category === 'restaurant');
  check('SMS "PayPal *Spotify" → streaming sin "PayPal" en el comercio', classify(byId('M27')).merchant === 'Spotify');
}

// ─────────────────────────────────────────────────────────────
// Catálogo completo de marcas (GuatemalaBrands.data): integridad, ambiguos, rendimiento
// ─────────────────────────────────────────────────────────────
console.log('\n=== Catálogo completo de marcas ===');
{
  // Integridad: categorías válidas y ningún alias que resuelva a otra marca/categoría (alias duplicados contradictorios).
  const validCats = new Set(EXPENSE_CATEGORIES.map(c => c.id));
  check('catálogo: más de 250 marcas', new Set(GT_BRANDS.map(b => b.name)).size > 250, String(GT_BRANDS.length));
  const badCat = GT_BRANDS.filter(b => !validCats.has(b.category)).map(b => b.name);
  check('catálogo: todas las categorías existen en categories.ts', badCat.length === 0, badCat.join(', '));
  const contradictions: string[] = [];
  for (const b of GT_BRANDS) {
    for (const alias of [b.name, ...b.aliases]) {
      const hit = findBrand(alias);
      if (!hit || hit.category !== b.category) contradictions.push(`"${alias}" (${b.name}/${b.category}) → ${hit ? hit.name + '/' + hit.category : 'null'}`);
      else if (hit.name !== b.name) contradictions.push(`"${alias}" lo reclaman ${b.name} y ${hit.name}`);
    }
  }
  check('catálogo: ningún alias duplicado entre marcas con categorías distintas', contradictions.length === 0, contradictions.slice(0, 5).join(' | '));
  check('catálogo: confidence solo high/medium/low', GT_BRANDS.every(b => !b.confidence || ['high', 'medium', 'low'].includes(b.confidence)));
  check('catálogo: lugares ambiguos también están en GT_PLACES', GT_AMBIGUOUS_PLACES.every(p => GT_PLACES.includes(p)));

  // Marcas nuevas por categoría
  const catOf = (n: string) => { const h = findBrand(n); return h ? h.category : null; };
  check('marca "Pollo Campero Z10" → restaurant', catOf('pollo campero z10') === 'restaurant');
  check('marca Pizza Hut / Burger King / Taco Bell → restaurant', ['pizza hut', 'burger king', 'taco bell'].every(n => catOf(n) === 'restaurant'));
  check('marca "Dollar City" y "DollarCity Mixco" → groceries', catOf('dollar city') === 'groceries' && catOf('dollarcity mixco') === 'groceries');
  check('marca Maxi Despensa / Despensa Familiar → groceries', catOf('maxi despensa') === 'groceries' && catOf('despensa familiar') === 'groceries');
  check('marca Meykos / Cruz Verde → pharmacy', catOf('meykos') === 'pharmacy' && catOf('cruz verde') === 'pharmacy');
  check('marca Texaco / Puma Energy → fuel', catOf('texaco') === 'fuel' && catOf('puma energy') === 'fuel');
  check('marca Cemaco / Siman / Max → shopping', ['cemaco', 'siman', 'max'].every(n => catOf(n) === 'shopping'));
  check('marca Tigo / Claro → internet; EEGSA / Energuate / Empagua → utilities',
    catOf('tigo') === 'internet' && catOf('claro') === 'internet' && ['eegsa', 'energuate', 'empagua'].every(n => catOf(n) === 'utilities'));
  check('delivery (Uber Eats, PedidosYa, Hugo, Rappi) → restaurant', ['uber eats', 'pedidosya', 'hugo', 'rappi'].every(n => catOf(n) === 'restaurant'));
  check('IRTRA / Xetulul / Xocomil → entertainment', ['irtra', 'xetulul', 'xocomil'].every(n => catOf(n) === 'entertainment'));
  check('San Martín → restaurant (decisión del usuario)', catOf('san martin') === 'restaurant');
  check('gasolineras = fuel y parqueos/Uber/transportes = transport (separados)',
    catOf('shell') === 'fuel' && catOf('uber') === 'transport' && catOf('transmetro') === 'transport');
  check('canon: "EEGSA WEB REF.:0000544" → merchant "EEGSA" (clave aprendida "eegsa")',
    extractMerchantAndLocation('PRF protege tu BAC VISA: compra Aprobada por Q 687.20 en EEGSA WEB REF.:0000544 GUATE el 29/07/26 07:42').merchant === 'EEGSA'
    && merchantKey('EEGSA WEB') === 'eegsa');

  // Ambiguos: solo si el comercio es la marca exacta o lo que sobra es una ubicación
  check('ambiguo: "PUMA STORE" NO es combustible (ropa deportiva)', findBrand('puma store')?.category === 'clothes' && findBrand('puma store')?.name === 'Puma Store');
  check('ambiguo: "Puma" suelto o con zona → Puma Energy (fuel)', findBrand('puma')?.name === 'Puma Energy' && findBrand('puma z10')?.category === 'fuel');
  check('ambiguo: "Puma Shoes" no es la gasolinera', findBrand('puma shoes') === null);
  check('ambiguo: "DELTA AIR LINES" → viajes, "Delta" suelto → fuel',
    findBrand('delta air lines')?.category === 'travel' && findBrand('delta airlines')?.name === 'Delta Air Lines' && findBrand('delta')?.category === 'fuel');
  check('ambiguo: "Total Play" no es combustible', findBrand('total play') === null && findBrand('total')?.category === 'fuel');
  check('ambiguo: "CLARO" solo es la marca; "claro que si" no', findBrand('claro')?.name === 'Claro' && findBrand('claro que si') === null);
  check('ambiguo: "Claro" con zona sí es la marca', findBrand('claro z10')?.name === 'Claro');
  check('ambiguo: "SUMA" sí; "Sumatoria" y "Suma de todo" no', findBrand('suma')?.category === 'groceries' && findBrand('sumatoria') === null && findBrand('suma de todo') === null);
  check('ambiguo: "Uno" solo es la gasolinera; "Uno de Mayo" no', findBrand('uno')?.category === 'fuel' && findBrand('uno de mayo') === null);
  check('ambiguo: "Max" solo; "Maxi Despensa" no es Max', findBrand('max')?.name === 'Max' && findBrand('maxi despensa')?.name === 'Maxi Despensa' && findBrand('maxwell') === null);
  check('ambiguo: "United" y "SAT" solo exactos', findBrand('united')?.category === 'travel' && findBrand('united states mall') === null
    && findBrand('sat')?.name === 'SAT' && findBrand('satelite') === null && findBrand('sat tienda') === null);
  check('ambiguo: "Click" / "Cuadra" / "Copa" exactos sí, con otro nombre no',
    findBrand('click')?.category === 'tech' && findBrand('click burger') === null && findBrand('cuadra')?.category === 'clothes'
    && findBrand('tienda cuadra') === null && findBrand('copa')?.category === 'travel' && findBrand('copa de oro') === null);
  check('ambiguo: ubicación pegada a la marca ambigua la acepta ("Suma Mixco", "Max Zona 10")',
    findBrand('suma mixco')?.name === 'Suma' && findBrand('max zona 10')?.name === 'Max');
  check('apple store sigue sin ser marca; "Apple.com/bill" → suscripciones', findBrand('apple store oakland') === null && findBrand('apple com bill')?.category === 'subscriptions');

  // Lugares: nuevos y ambiguos sin vaciar el nombre
  check('splitLocation lugar nuevo al final ("Ferreteria Lopez Metronorte")', splitLocation('Ferreteria Lopez Metronorte').location === 'Metronorte');
  check('splitLocation "Cafe Cayala" separa Cayala y "Cayala" solo no se vacía',
    splitLocation('Cafe Cayala').location === 'Cayala' && splitLocation('Cayala').location === null);
  check('splitLocation "Libreria Nueva Zona 14" por patrón', splitLocation('Libreria Nueva Zona 14').location === 'Zona 14');
  check('splitLocation ambiguos nuevos ("La Florida", "Santa Rosa") solos no se vacían',
    splitLocation('La Florida').location === null && splitLocation('Santa Rosa').location === null);

  // Rendimiento: el índice se construye una vez; clasificar 2000 SMS sintéticos tarda poco
  const brandNames = GT_BRANDS.map(b => b.name.toUpperCase());
  const places = ['ZONA 10', 'MIRAFLORES', 'MIXCO', '#12', 'PRADERA', 'CAYALA', ''];
  const t0 = Date.now();
  let classified = 0;
  for (let i = 0; i < 2000; i++) {
    const m = `${brandNames[i % brandNames.length]} ${places[i % places.length]}`.trim();
    const r = classifyBankSms({ body: visaBody(m), receivedAt: new Date(2026, 9, 1, 10, 0).getTime() });
    if (r.accepted) classified++;
  }
  const elapsed = Date.now() - t0;
  check('rendimiento: 2000 SMS clasificados en menos de 3 s', elapsed < 3000, elapsed + ' ms');
  check('rendimiento: los 2000 SMS sintéticos se aceptan', classified === 2000, String(classified));
  console.log(`  (2000 SMS en ${elapsed} ms)`);
}

// ─────────────────────────────────────────────────────────────
// (g) misma tabla con TZ=UTC: el día debe coincidir (getters locales)
// ─────────────────────────────────────────────────────────────
process.env.TZ = 'UTC';
check('TZ UTC activa', new Date(2026, 9, 5, 12, 0).getTimezoneOffset() === 0, String(new Date(2026, 9, 5, 12, 0).getTimezoneOffset()));
console.log('\n=== (g) Corpus con TZ=UTC ===');
runCorpus('TZ=UTC', false);

console.log(`\n${checks} comprobaciones, ${failures} fallos`);
process.exit(failures ? 1 : 0);
