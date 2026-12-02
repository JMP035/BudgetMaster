import React, { useState } from "react";
import { Platform, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import DateTimePicker from "@react-native-community/datetimepicker";
import { Ionicons } from "@expo/vector-icons";
import { C } from "../theme";
import { parseAmount } from "../services/storage";
import { balanceModeOf } from "../services/Balances";
import type { Account, Currency, Transaction } from "../services/storage";
import type { CardStatement } from "../services/CardStatement";
import { findOutflowForManualPayment } from "../services/CardStatement";
import { reliableConversion, suggestToAmount } from "../services/TransferForm";
import { currencyNoun, formatShortDay } from "../services/BudgetBreakdown";
import { formatMoney, shortDateLabel } from "../services/format";
import { GlassBackground } from "./GlassCard";
import { GlassButton } from "./GlassButton";
import { GlassSheet } from "./GlassSheet";
import { InlineNotice } from "./InlineNotice";

type Cur = "Q" | "USD";
const CURS: Cur[] = ["Q", "USD"];

/** «Q 100.00 · $ 5.00» de lo que falta en un estado (solo las monedas con saldo). */
function remainingLabel(s: CardStatement): string {
    return [s.remaining.Q > 0.005 ? formatMoney(s.remaining.Q, "Q") : null, s.remaining.USD > 0.005 ? formatMoney(s.remaining.USD, "USD") : null]
        .filter(Boolean).join(" · ");
}

/**
 * Selector del estado (corte) cuando hay más de uno por pagar: un chip por estado, «Al 9 nov» y lo que falta.
 * Con un solo estado no se muestra nada.
 */
function StatementPicker({ statements, selected, onSelectCut }: {
    statements: CardStatement[];
    selected: string;
    onSelectCut: (cutKey: string) => void;
}) {
    if (statements.length <= 1) return null;
    return (
        <View>
            <Text style={st.lbl}>ESTADO</Text>
            <View style={st.chipWrap}>
                {statements.map(s => {
                    const on = s.cutKey === selected;
                    const rest = remainingLabel(s);
                    return (
                        <TouchableOpacity
                            key={s.cutKey}
                            style={[st.chip, st.stmtChip, on && st.chipActive]}
                            onPress={() => onSelectCut(s.cutKey)}
                            accessibilityRole="button"
                            accessibilityLabel={`Estado al ${formatShortDay(s.cut)}. ${rest ? "Falta " + rest : "Pagado"}`}
                            accessibilityState={{ selected: on }}
                        >
                            <Text style={[st.chipTxt, on && { color: C.textPrimary }]} numberOfLines={1}>Al {formatShortDay(s.cut)}</Text>
                            <Text style={st.stmtChipSub} numberOfLines={2}>{rest ? `Falta ${rest}` : "Pagado"}</Text>
                        </TouchableOpacity>
                    );
                })}
            </View>
        </View>
    );
}

/** Texto editable de un monto (sin separador de miles; 2 decimales). */
function inputText(n: number): string {
    return n > 0 ? String(Math.round(n * 100) / 100) : "";
}

// ─────────────────────────────────────────────────────────────
// HOJA — INGRESAR EL MONTO REAL DEL ESTADO DE CUENTA
// ─────────────────────────────────────────────────────────────
export function StatementAmountSheet({ card, statement, statements, onSelectCut, onSave, onClose }: {
    card: Account;
    /** Estado elegido (el que se edita). */
    statement: CardStatement;
    /** Estados entre los que se puede elegir (con uno solo no se muestra el selector). */
    statements?: CardStatement[];
    onSelectCut?: (cutKey: string) => void;
    onSave: (amounts: { Q?: number; USD?: number }) => void;
    onClose: () => void;
}) {
    const [q, setQ] = useState(statement.real?.Q !== undefined ? String(statement.real.Q) : "");
    const [usd, setUsd] = useState(statement.real?.USD !== undefined ? String(statement.real.USD) : "");
    const [error, setError] = useState("");

    const handleSave = () => {
        const out: { Q?: number; USD?: number } = {};
        for (const [cur, text] of [["Q", q], ["USD", usd]] as Array<[Cur, string]>) {
            if (!text.trim()) continue;
            const n = parseAmount(text);
            if (isNaN(n) || n < 0) { setError(`Revisa el monto en ${cur}.`); return; }
            out[cur] = n;
        }
        onSave(out);
        onClose();
    };

    return (
        <GlassSheet
            onClose={onClose}
            title="Monto real del estado"
            icon="document-text-outline"
            footer={
                <View style={st.footer}>
                    {!!error && <InlineNotice variant="error" text={error} />}
                    <GlassButton label="Guardar" icon="save-outline" onPress={handleSave} />
                </View>
            }
        >
            <Text style={st.sub}>{card.name} · estado al {formatShortDay(statement.cut)}</Text>
            {!!statements && !!onSelectCut && (
                <StatementPicker statements={statements} selected={statement.cutKey} onSelectCut={onSelectCut} />
            )}
            <Text style={st.hint}>
                Escribe lo que dice tu estado de cuenta (el banco lo manda por correo, no por SMS). Cada moneda se paga por separado. Si dejas un campo vacío, la app usa su estimado: los cargos de esa tarjeta en ese ciclo.
            </Text>
            {CURS.map(cur => (
                <View key={cur}>
                    <Text style={st.lbl}>{cur === "Q" ? "SALDO EN QUETZALES" : "SALDO EN DÓLARES"}</Text>
                    <View style={st.amtRow}>
                        <Text style={st.cur}>{cur === "Q" ? "Q" : "$"}</Text>
                        <TextInput
                            style={st.amtInput}
                            value={cur === "Q" ? q : usd}
                            onChangeText={v => { if (cur === "Q") setQ(v); else setUsd(v); setError(""); }}
                            placeholder="0.00"
                            placeholderTextColor={C.textMuted}
                            keyboardType="decimal-pad"
                            accessibilityLabel={`Monto real en ${cur}`}
                        />
                    </View>
                    <Text style={st.hint}>Estimado: {formatMoney(statement.estimated[cur], cur)}</Text>
                </View>
            ))}
            <View style={{ height: 8 }} />
        </GlassSheet>
    );
}

// ─────────────────────────────────────────────────────────────
// HOJA — REGISTRAR EL PAGO DE LA TARJETA
// ─────────────────────────────────────────────────────────────
/** «quetzales» / «dólares» / «euros»… para «Lo pagaste en …». */
function currencyWord(c: Currency): string {
    return c === "Q" ? "quetzales" : currencyNoun(c);
}

function currencyPrefix(c: Currency): string {
    return c === "Q" ? "Q" : c === "USD" ? "$" : c === "EUR" ? "€" : c;
}

export function CardPaymentSheet({
    card, statement, statements, onSelectCut, fromChoices, initialFromId, transactions = [], exchangeRate = 0, smsOn = false, onSave, onClose,
}: {
    card: Account;
    /** Estado elegido (al que va el pago). */
    statement: CardStatement;
    /** Estados con saldo entre los que se puede elegir (con uno solo no se muestra el selector). */
    statements?: CardStatement[];
    onSelectCut?: (cutKey: string) => void;
    /** Cuentas de las que puede salir el pago (no tarjetas). */
    fromChoices: Account[];
    /** Cuenta de origen ya elegida (por ejemplo, desde «Transferir»); si no, la «cuenta con la que pagas» de la tarjeta. */
    initialFromId?: string;
    /** Movimientos: para unir el pago con la salida SMS de la cuenta de origen (D-5). */
    transactions?: Transaction[];
    /** Tipo de cambio de Ajustes (Q por USD): sugiere «Lo pagaste en …». */
    exchangeRate?: number;
    /** Con los SMS apagados no se busca la salida SMS para unirla. */
    smsOn?: boolean;
    onSave: (p: {
        amounts: { Q?: number; USD?: number }; fromAccountId?: string; date: Date;
        fromAmounts?: { Q?: number; USD?: number }; linkOutIds?: { Q?: string; USD?: string };
    }) => void;
    onClose: () => void;
}) {
    const [q, setQ] = useState(inputText(statement.remaining.Q));
    const [usd, setUsd] = useState(inputText(statement.remaining.USD));
    const [fromId, setFromId] = useState<string | null>(
        initialFromId && fromChoices.some(a => a.id === initialFromId) ? initialFromId
            : card.payFromAccountId && fromChoices.some(a => a.id === card.payFromAccountId) ? card.payFromAccountId : null,
    );
    const [date, setDate] = useState(() => {
        const n = new Date();
        return new Date(n.getFullYear(), n.getMonth(), n.getDate(), 12, 0, 0, 0);
    });
    const [showPicker, setShowPicker] = useState(false);
    const [error, setError] = useState("");
    // D-5: lo que salió de la cuenta de origen si es de otra moneda (null = todavía no lo editó: se usa la sugerencia).
    const [fromText, setFromText] = useState<{ Q: string | null; USD: string | null }>({ Q: null, USD: null });
    const maxDate = new Date();
    maxDate.setHours(23, 59, 59, 999);
    const dateLabel = shortDateLabel(date);
    const toNoon = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0, 0);

    const fromAcc = fromChoices.find(a => a.id === fromId);
    const fromMode = fromAcc ? balanceModeOf(fromAcc) : null;
    const typed = (cur: Cur) => { const n = parseAmount(cur === "Q" ? q : usd); return isNaN(n) ? 0 : n; };
    // Se pregunta «Lo pagaste en …» si la cuenta de origen es de otra moneda que se puede convertir con confianza.
    const needsConv = (cur: Cur) => !!fromAcc && fromAcc.currency !== cur && reliableConversion(cur, fromAcc.currency) && typed(cur) > 0;
    const suggested = (cur: Cur) => {
        const s = fromAcc ? suggestToAmount(typed(cur), cur, fromAcc.currency, exchangeRate) : null;
        return s ? inputText(s) : "";
    };
    const fromValue = (cur: Cur) => fromText[cur] ?? suggested(cur);
    const fromNumber = (cur: Cur) => { const n = parseAmount(fromValue(cur)); return isNaN(n) ? 0 : n; };
    // Salida SMS de la cuenta de origen que es este mismo pago: se une para no descontar dos veces (D-5).
    const links: Array<{ cur: Cur; out: Transaction }> = [];
    if (smsOn && fromAcc) {
        const used = new Set<string>();
        for (const cur of CURS) {
            if (!(typed(cur) > 0)) continue;
            const amt = needsConv(cur) ? fromNumber(cur) : fromAcc.currency === cur ? typed(cur) : 0;
            if (!(amt > 0)) continue;
            const out = findOutflowForManualPayment(transactions.filter(t => !used.has(t.id)), fromAcc.id, fromAcc.currency, amt, date);
            if (out) { used.add(out.id); links.push({ cur, out }); }
        }
    }

    const handleSave = () => {
        const amounts: { Q?: number; USD?: number } = {};
        for (const [cur, text] of [["Q", q], ["USD", usd]] as Array<[Cur, string]>) {
            if (!text.trim()) continue;
            const n = parseAmount(text);
            if (isNaN(n) || n < 0) { setError(`Revisa el monto en ${cur}.`); return; }
            if (n > 0) amounts[cur] = n;
        }
        if (amounts.Q === undefined && amounts.USD === undefined) { setError("Ingresa cuánto pagaste."); return; }
        const fromAmounts: { Q?: number; USD?: number } = {};
        for (const cur of CURS) {
            if (!needsConv(cur)) continue;
            const n = parseAmount(fromValue(cur));
            if (isNaN(n) || n <= 0) { setError(`Revisa lo que pagaste en ${currencyWord(fromAcc!.currency)}.`); return; }
            fromAmounts[cur] = n;
        }
        const linkOutIds: { Q?: string; USD?: string } = {};
        for (const l of links) linkOutIds[l.cur] = l.out.id;
        onSave({
            amounts, ...(fromId ? { fromAccountId: fromId } : {}), date,
            ...(Object.keys(fromAmounts).length > 0 ? { fromAmounts } : {}),
            ...(links.length > 0 ? { linkOutIds } : {}),
        });
        onClose();
    };

    // El aviso dice lo que de verdad pasa con la cuenta elegida según cómo lleva su saldo.
    const convCur = CURS.find(needsConv);
    const fromHint = fromAcc && convCur && fromMode !== "none"
        ? `El pago baja ${formatMoney(fromNumber(convCur), fromAcc.currency)} de ${fromAcc.name} y deja pagados ${formatMoney(typed(convCur), convCur)} del estado: no es un gasto nuevo.`
        : !fromAcc
        ? "Sin cuenta de origen, el pago solo queda registrado en la tarjeta y no baja el saldo de ninguna cuenta. Nunca es un gasto nuevo."
        : fromMode === "none"
            ? `${fromAcc.name} no lleva saldo, así que su saldo no cambia. El pago queda registrado como transferencia a la tarjeta: no es un gasto nuevo.`
            : fromMode === "auto"
                ? `El pago baja el saldo de ${fromAcc.name} (se calcula solo con tus movimientos) y queda registrado como transferencia a la tarjeta: no es un gasto nuevo.`
                : `El pago baja el saldo guardado de ${fromAcc.name} y queda registrado como transferencia a la tarjeta: no es un gasto nuevo.`;

    return (
        <GlassSheet
            onClose={onClose}
            title="Registrar pago"
            icon="card-outline"
            footer={
                <View style={st.footer}>
                    {!!error && <InlineNotice variant="error" text={error} />}
                    <GlassButton label="Registrar pago" icon="checkmark" onPress={handleSave} />
                </View>
            }
        >
            <Text style={st.sub}>{card.name} · estado al {formatShortDay(statement.cut)}</Text>
            {!!statements && !!onSelectCut && (
                <StatementPicker statements={statements} selected={statement.cutKey} onSelectCut={onSelectCut} />
            )}
            <Text style={st.hint}>
                Pagar la tarjeta no es un gasto nuevo: es una transferencia de tu cuenta a la tarjeta, así que no suma a tus gastos del período. Puedes pagar solo una parte; lo que falte sigue pendiente.
            </Text>
            {CURS.map(cur => (
                <View key={cur}>
                    <Text style={st.lbl}>{cur === "Q" ? "PAGO EN QUETZALES" : "PAGO EN DÓLARES"}</Text>
                    <View style={st.amtRow}>
                        <Text style={st.cur}>{cur === "Q" ? "Q" : "$"}</Text>
                        <TextInput
                            style={st.amtInput}
                            value={cur === "Q" ? q : usd}
                            onChangeText={v => { if (cur === "Q") setQ(v); else setUsd(v); setError(""); }}
                            placeholder="0.00"
                            placeholderTextColor={C.textMuted}
                            keyboardType="decimal-pad"
                            accessibilityLabel={`Pago en ${cur}`}
                        />
                    </View>
                    <Text style={st.hint}>Falta: {formatMoney(statement.remaining[cur], cur)}</Text>
                    {needsConv(cur) && fromAcc && (
                        <View>
                            <Text style={st.lbl}>{`LO PAGASTE EN ${currencyWord(fromAcc.currency).toUpperCase()}`}</Text>
                            <View style={st.amtRow}>
                                <Text style={st.cur}>{currencyPrefix(fromAcc.currency)}</Text>
                                <TextInput
                                    style={st.amtInput}
                                    value={fromValue(cur)}
                                    onChangeText={v => { setFromText(prev => ({ ...prev, [cur]: v })); setError(""); }}
                                    placeholder="0.00"
                                    placeholderTextColor={C.textMuted}
                                    keyboardType="decimal-pad"
                                    accessibilityLabel={`Lo pagaste en ${currencyWord(fromAcc.currency)}`}
                                />
                            </View>
                            <Text style={st.hint}>Escribe lo que de verdad salió de {fromAcc.name}; el banco usa su propio tipo de cambio.</Text>
                        </View>
                    )}
                </View>
            ))}

            <Text style={st.lbl}>FECHA DEL PAGO</Text>
            <TouchableOpacity
                style={st.dateField}
                onPress={() => setShowPicker(v => !v)}
                activeOpacity={0.75}
                accessibilityRole="button"
                accessibilityLabel={`Fecha del pago: ${dateLabel}. Toca para cambiarla`}
            >
                <GlassBackground radius={12} blur={false} />
                <Ionicons name="calendar-outline" size={18} color={C.primaryLight} style={{ marginRight: 10 }} />
                <Text style={st.dateTxt}>{dateLabel}</Text>
                <Ionicons name="chevron-down" size={16} color={C.textSub} />
            </TouchableOpacity>
            {showPicker && Platform.OS === "android" && (
                <DateTimePicker
                    value={date}
                    mode="date"
                    display="default"
                    maximumDate={maxDate}
                    onChange={(event, selected) => {
                        setShowPicker(false);
                        if (event.type === "set" && selected) setDate(toNoon(selected));
                    }}
                />
            )}
            {showPicker && Platform.OS === "ios" && (
                <View style={st.iosPickerWrap}>
                    <DateTimePicker
                        value={date}
                        mode="date"
                        display="inline"
                        themeVariant="dark"
                        maximumDate={maxDate}
                        accentColor={C.primary}
                        onChange={(_e, selected) => { if (selected) setDate(toNoon(selected)); }}
                    />
                    <TouchableOpacity style={st.iosPickerDone} onPress={() => setShowPicker(false)}>
                        <Text style={st.iosPickerDoneTxt}>Listo</Text>
                    </TouchableOpacity>
                </View>
            )}

            <Text style={st.lbl}>CUENTA DE ORIGEN</Text>
            <View style={st.chipWrap}>
                <TouchableOpacity
                    style={[st.chip, fromId === null && st.chipActive]}
                    onPress={() => setFromId(null)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: fromId === null }}
                >
                    <Text style={[st.chipTxt, fromId === null && { color: C.textPrimary }]} numberOfLines={1}>Sin cuenta</Text>
                </TouchableOpacity>
                {fromChoices.map(a => (
                    <TouchableOpacity
                        key={a.id}
                        style={[st.chip, fromId === a.id && st.chipActive]}
                        onPress={() => setFromId(a.id)}
                        accessibilityRole="button"
                        accessibilityLabel={a.name}
                        accessibilityState={{ selected: fromId === a.id }}
                    >
                        <View style={[st.dot, { backgroundColor: a.color }]} />
                        <Text style={[st.chipTxt, fromId === a.id && { color: C.textPrimary }]} numberOfLines={1}>{a.name}</Text>
                    </TouchableOpacity>
                ))}
            </View>
            <Text style={st.hint}>{fromHint}</Text>
            {links.map(l => (
                <InlineNotice
                    key={l.out.id}
                    variant="info"
                    style={st.linkNotice}
                    text={`Se une con el SMS de ${l.out.bank || "tu banco"} por ${formatMoney(l.out.amount, l.out.currency)} del ${shortDateLabel(new Date(l.out.date))}: no se descuenta dos veces.`}
                />
            ))}
            <View style={{ height: 8 }} />
        </GlassSheet>
    );
}

const st = StyleSheet.create({
    footer: { gap: 10, paddingTop: 12 },
    sub: { color: C.textPrimary, fontSize: 15, fontWeight: "700", marginBottom: 6 },
    lbl: { color: C.textSub, fontSize: 11, fontWeight: "700", letterSpacing: 1.2, marginBottom: 8, marginTop: 16 },
    hint: { color: C.textSub, fontSize: 12, lineHeight: 17, marginTop: 6 },
    amtRow: { flexDirection: "row", alignItems: "center", backgroundColor: C.glassInput, borderRadius: 12, borderWidth: 1, borderColor: C.glassInputBorder, paddingHorizontal: 14, paddingVertical: 10 },
    amtInput: { flex: 1, color: C.text, fontSize: 18, fontWeight: "700" },
    cur: { color: C.textSub, fontSize: 16, fontWeight: "700", marginRight: 8 },
    dateField: { flexDirection: "row", alignItems: "center", borderRadius: 12, paddingHorizontal: 14, paddingVertical: 14, overflow: "hidden" },
    dateTxt: { flex: 1, color: C.text, fontSize: 15, fontWeight: "700" },
    iosPickerWrap: { marginTop: 8 },
    iosPickerDone: { alignSelf: "flex-end", paddingHorizontal: 16, paddingVertical: 8 },
    iosPickerDoneTxt: { color: C.primaryLight, fontWeight: "800" },
    chipWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    chip: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16, borderWidth: 1, borderColor: C.glassInputBorder, backgroundColor: C.glassInput },
    chipActive: { borderColor: C.glassActiveBorder, backgroundColor: C.glassActive },
    chipTxt: { color: C.textSub, fontSize: 12, fontWeight: "700", flexShrink: 1 },
    dot: { width: 10, height: 10, borderRadius: 5 },
    stmtChip: { flexDirection: "column", alignItems: "flex-start", gap: 2 },
    stmtChipSub: { color: C.textSub, fontSize: 11, flexShrink: 1 },
    linkNotice: { marginTop: 10 },
});
