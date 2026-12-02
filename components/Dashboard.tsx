import { Ionicons } from "@expo/vector-icons";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
    ActivityIndicator, Animated, Easing, Linking, Modal, Platform, RefreshControl,
    ScrollView, StyleSheet, Text, TouchableOpacity, View
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { compactPeriodLabel } from "../services/FinancialPeriod";
import {
    Account, CategoryBudget, CreditInstallment, FixedExpense, IncomeSource,
    FinancialPeriod, SavingsGoal, StorageService, Transaction, UserSettings,
    calcCreditCommitments, calcNetWorthFromAccounts,
    getAccountMonthlyInstallmentTotal, getCurrentFinancialPeriod,
    getDaysUntilNextPayment, getMonthlyInstallmentTotal, isFixedExpenseOverdue
} from "../services/storage";
import { isBalanceTracked } from "../services/Balances";
import { SmsService } from "../services/SmsService";
import type { SmsPermissionDetail, SmsSyncMode, SyncResult } from "../services/SmsService";
import { smsPermissionHelp } from "../services/SmsPermissionHelp";
import GettingStartedCard from "./GettingStartedCard";
import type { GuideSettingsSection } from "./GettingStartedCard";
import { NotificationService } from "../services/NotificationService";
import { getCat } from "../categories";
import { C } from "../theme";
import { useTutorialRef, useTutorialScroll } from "../context/TutorialContext";
import { HelpButton } from "./HelpButton";
import { GlassCard, GlassBackground } from "./GlassCard";
import GradientText from "./GradientText";
import Money from "./Money";
import { formatMoney, plural } from "../services/format";
import { fixedCycleConfig, fixedDueInfo } from "../services/FixedCycle";
import { isSmsFeatureOn } from "../services/features";
import { GlassDialog } from "./GlassDialog";
import type { GlassDialogProps, GlassDialogStat } from "./GlassDialog";
import SmsInboxModal from "./SmsInboxModal";
import SmsPendingSheet, { countPending } from "./SmsPendingSheet";
import { InlineNotice } from "./InlineNotice";
import { useGlassDialog } from "./GlassDialogProvider";
import { useUndoLastSync } from "./useUndoLastSync";
import PeriodStartSheet from "./PeriodStartSheet";
import { capacityFor } from "../services/Capacity";
import type { CapacityContext, CapacityResult } from "../services/Capacity";
import { sanitizePayRules } from "../services/PayCalendar";
import { fmtDM, incomeQOf, spentQOf, txsInPeriod } from "../services/NotificationTexts";
import { computeFinancialScore } from "../services/FinancialScore";
import type { ScoreFactor, ScoreResult } from "../services/FinancialScore";
import { isTransferLike } from "../services/BudgetBreakdown";
import { countsAsExpense, countsAsIncome, isPendingTransfer, pendingTransfersOf } from "../services/SpendingRules";
import { movableAccounts, pendingTransferItems } from "../services/TransferQuestions";
import TransferQuestionsModal from "./TransferQuestionsModal";
import { periodBudgetLimit } from "../services/PeriodBudget";
import {
    capacityBasisText, capacityChipText, capacityLevelLabel, capacityPct, capacityTone, dueInText,
} from "../services/NotifUi";
import type { CapacityTone } from "../services/NotifUi";

type SyncDialogState = Omit<GlassDialogProps, "visible" | "onClose">;

// Estadísticas del diálogo de sincronización: las 3 primeras siempre, el resto solo si > 0.
function buildSyncStats(r: SyncResult): { stats: GlassDialogStat[]; footnote?: string } {
    const st = r.stats;
    const stats: GlassDialogStat[] = [
        { icon: "mail-outline", label: r.mode === "full" ? "SMS revisados (últimos 3 meses)" : "SMS revisados", value: st.totalRead },
        { icon: "business-outline", label: "Mensajes bancarios", value: st.bankCandidates },
        { icon: "copy-outline", label: "Ya registrados", value: st.duplicates + st.dismissedByUser },
    ];
    if (r.fixedAutoMarked.length > 0) stats.push({ icon: "calendar-outline", label: "Gastos fijos pagados", value: r.fixedAutoMarked.length, tone: "positive" });
    if (st.installments > 0) stats.push({ icon: "layers-outline", label: "Compras a cuotas", value: st.installments, tone: "positive" });
    if (st.neutral > 0) stats.push({ icon: "swap-horizontal-outline", label: "Pagos de tarjeta y transferencias neutras", value: st.neutral });
    if (st.promos > 0) stats.push({ icon: "megaphone-outline", label: "Promociones y ofertas omitidas", value: st.promos, tone: "muted" });
    if (st.otp > 0) stats.push({ icon: "key-outline", label: "Códigos y alertas de seguridad omitidos", value: st.otp, tone: "muted" });
    if (st.declined > 0) stats.push({ icon: "close-circle-outline", label: "Transacciones rechazadas omitidas", value: st.declined, tone: "muted" });
    if (st.notices + st.info > 0) stats.push({ icon: "notifications-outline", label: "Avisos informativos del banco (sin movimiento)", value: st.notices + st.info, tone: "muted" });
    if (st.ownTransfers > 0) stats.push({ icon: "repeat-outline", label: "Transferencias entre tus cuentas", value: st.ownTransfers, tone: "muted" });
    if (st.unparsed > 0) stats.push({ icon: "help-circle-outline", label: "Mensajes sin clasificar", value: st.unparsed, tone: "warning" });
    return { stats, footnote: st.installments > 0 ? "Revísalas en Cuentas → Visacuotas." : undefined };
}

// ─────────────────────────────────────────────────────────────
// BARRA ANIMADA
// ─────────────────────────────────────────────────────────────
function AnimBar({ pct, color }: { pct: number; color: string }) {
    const anim = useRef(new Animated.Value(0)).current;
    useEffect(() => {
        Animated.timing(anim, { toValue: Math.min(pct, 100), duration: 900, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
    }, [pct]);
    const w = anim.interpolate({ inputRange: [0, 100], outputRange: ["0%", "100%"] });
    return (
        <View style={{ height: 6, backgroundColor: C.bgDeep, borderRadius: 3, overflow: "hidden", borderWidth: 1, borderColor: C.cardBorder }}>
            <Animated.View style={{ height: "100%", width: w, backgroundColor: color, borderRadius: 3 }} />
        </View>
    );
}

// ─────────────────────────────────────────────────────────────
// BUDGET RING
// ─────────────────────────────────────────────────────────────
export function BudgetRing({ spent, limit, currency }: { spent: number; limit: number; currency: string }) {
    // ratio = lo gastado frente al presupuesto (puede pasar de 1); pct solo dibuja el anillo, que se llena hasta 100 %.
    const ratio = limit > 0 ? spent / limit : 0;
    const pct = Math.min(ratio, 1);
    const ringColor = spent > limit ? C.danger : pct > 0.8 ? C.warning : C.primaryLight;
    return (
        <View style={{ alignItems: "center" }}>
            <View style={[s.ringBg, { width: 160, height: 160, borderRadius: 80, borderWidth: 14 }]}>
                <View style={{
                    position: "absolute", width: 160, height: 160, borderRadius: 80, borderWidth: 14,
                    borderColor: "transparent",
                    borderTopColor: ringColor,
                    borderRightColor: pct > 0.25 ? ringColor : "transparent",
                    borderBottomColor: pct > 0.5 ? ringColor : "transparent",
                    borderLeftColor: pct > 0.75 ? ringColor : "transparent",
                    transform: [{ rotate: "-90deg" }],
                }} />
                <View style={{ alignItems: "center" }}>
                    <Text style={{ color: ringColor, fontSize: 24, fontWeight: "900" }}>{Math.round(ratio * 100)}%</Text>
                    <Text style={{ color: C.textSub, fontSize: 10, marginTop: 2, letterSpacing: 1 }}>USADO</Text>
                </View>
            </View>
            <Money amount={spent} currency={currency} size="md" containerStyle={{ marginTop: 12, alignSelf: "stretch" }} align="center" />
            <Text style={{ color: C.textMuted, fontSize: 12 }}>{`de ${formatMoney(limit, currency)}`}</Text>
        </View>
    );
}

export function MiniBarChart({ data, color, labels }: { data: number[]; color: string; labels: string[] }) {
    const max = Math.max(...data, 1);
    return (
        <View style={{ flexDirection: "row", alignItems: "flex-end", height: 60, gap: 4 }}>
            {data.map((val, i) => (
                <View key={i} style={{ flex: 1, alignItems: "center" }}>
                    <View style={{ width: "80%", height: Math.max(4, (val / max) * 50), backgroundColor: color, borderRadius: 3, opacity: i === data.length - 1 ? 1 : 0.4 }} />
                    <Text style={{ color: C.textMuted, fontSize: 9, marginTop: 3 }}>{labels[i]}</Text>
                </View>
            ))}
        </View>
    );
}

// ─────────────────────────────────────────────────────────────
// SCORE FINANCIERO
// ─────────────────────────────────────────────────────────────
function ScoreWidget({ result, periodLabel, onInfo }: { result: ScoreResult; periodLabel: string; onInfo: () => void }) {
    const score = result.score;
    const savingsPending = result.factors.some(f => f.id === "savings" && f.state === "pending");
    const anim = useRef(new Animated.Value(0)).current;
    const color = score >= 80 ? C.income : score >= 60 ? C.accent : score >= 40 ? C.warning : C.danger;
    const label = score >= 80 ? "Excelente" : score >= 60 ? "Bueno" : score >= 40 ? "Regular" : "Crítico";

    useEffect(() => {
        Animated.timing(anim, { toValue: score, duration: 1200, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
    }, [score]);

    const w = anim.interpolate({ inputRange: [0, 100], outputRange: ["0%", "100%"] });

    return (
        <GlassCard style={s.glassOuter} contentStyle={s.scoreCard}>
            <View style={s.scoreHeader}>
                <View style={[s.scoreIconBg, { backgroundColor: color + "22" }]}>
                    <Ionicons name="shield-checkmark-outline" size={20} color={color} />
                </View>
                <View style={{ flex: 1 }}>
                    <Text style={s.scoreTitle}>Score Financiero</Text>
                    <Text style={[s.scoreLabel, { color }]}>{label}</Text>
                </View>
                {score >= 60 ? <GradientText text={String(score)} style={s.scoreValue} /> : <Text style={[s.scoreValue, { color }]}>{score}</Text>}
                <Text style={s.scoreMax}>/100</Text>
                <TouchableOpacity onPress={onInfo} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} accessibilityRole="button" accessibilityLabel="Cómo se calcula el score">
                    <Ionicons name="information-circle-outline" size={20} color={C.textSub} />
                </TouchableOpacity>
            </View>
            <View style={{ height: 8, backgroundColor: C.bgDeep, borderRadius: 4, overflow: "hidden", borderWidth: 1, borderColor: C.cardBorder }}>
                <Animated.View style={{ height: "100%", width: w, backgroundColor: color, borderRadius: 4 }} />
            </View>
            <Text style={s.scoreHint}>
                {score >= 80 ? "Disciplina financiera ejemplar. Sigue así." :
                    score >= 60 ? "Vas bien. Pequeños ajustes te llevan al siguiente nivel." :
                        score >= 40 ? "Hay oportunidades de mejora importantes." :
                            "Situación crítica. Revisa tu presupuesto urgente."}
            </Text>
            <Text style={s.scoreSource}>{`Se calcula con lo que registras en tu período actual (${periodLabel}), no con tu ingreso declarado.`}</Text>
            {savingsPending && <Text style={s.scoreSource}>Tu ingreso de este período aún no aparece: el ahorro todavía no suma.</Text>}
        </GlassCard>
    );
}

// ─────────────────────────────────────────────────────────────
// TARJETA DE BALANCE POR MONEDA
// ─────────────────────────────────────────────────────────────
function CurrencyCard({ currency, income, expense }: { currency: string; income: number; expense: number }) {
    const balance = income - expense;
    const accentColor = currency === "Q" ? C.primary : C.fx;
    return (
        <GlassCard style={s.glassOuter} contentStyle={s.currencyCard} topAccentColor={accentColor} topAccentWidth={3}>
            <View style={s.currencyHeader}>
                <View style={[s.currencyBadge, { backgroundColor: accentColor + "22" }]}>
                    <Text style={[s.currencySymbol, { color: accentColor }]}>{currency}</Text>
                </View>
                <Text style={s.currencyTitle}>{currency === "Q" ? "QUETZALES" : currency === "USD" ? "DÓLARES" : currency}</Text>
            </View>
            <View style={s.currencyRow}>
                <View style={s.currencyItem}>
                    <Text style={s.currencyLbl}>INGRESOS</Text>
                    <Money amount={income} currency={currency} size="md" tone="income" align="center" containerStyle={s.moneyFill} />
                </View>
                <View style={s.currencyDivider} />
                <View style={s.currencyItem}>
                    <Text style={s.currencyLbl}>GASTOS</Text>
                    <Money amount={expense} currency={currency} size="md" tone="expense" align="center" containerStyle={s.moneyFill} />
                </View>
                <View style={s.currencyDivider} />
                <View style={s.currencyItem}>
                    <Text style={s.currencyLbl}>NETO</Text>
                    <Money amount={balance} currency={currency} size="md" tone="auto" sign="always" align="center" containerStyle={s.moneyFill} />
                </View>
            </View>
        </GlassCard>
    );
}

// ─────────────────────────────────────────────────────────────
// WIDGET CUENTAS
// ─────────────────────────────────────────────────────────────
function AccountsWidget({ accounts, installments, settings, onPress }: {
    accounts: Account[]; installments: CreditInstallment[];
    settings: UserSettings; onPress: () => void;
}) {
    const active = accounts.filter(a => a.isActive);
    const { totalQ, totalUSD, totalEUR, totalGBP } = calcNetWorthFromAccounts(active, settings.exchangeRate);
    const monthlyInst = getMonthlyInstallmentTotal(installments, settings.exchangeRate);
    const { installmentsPendingQ } = calcCreditCommitments(installments, settings.exchangeRate);
    const creditCards = active.filter(a => a.type === "credit");
    // Sin ninguna cuenta con saldo no hay "neto" que mostrar (el saldo es opcional).
    const anyTracked = active.some(a => a.type !== "credit" && isBalanceTracked(a));

    return (
        <TouchableOpacity style={s.glassOuter} onPress={onPress} activeOpacity={0.8}>
            <GlassCard contentStyle={s.widgetCard}>
            <View style={s.widgetHeader}>
                <Ionicons name="wallet-outline" size={18} color={C.primaryLight} />
                <Text style={s.widgetTitle}>Mis Cuentas</Text>
                <Text style={[s.widgetBadgeTxt, { color: C.textMuted }]}>{active.length} cuenta{active.length !== 1 ? "s" : ""}</Text>
                <Ionicons name="chevron-forward" size={16} color={C.textMuted} />
            </View>

            <View style={s.accountsRow}>
                {anyTracked && (
                    <View style={s.accountsItem}>
                        <Text style={s.accountsLbl}>NETO Q</Text>
                        <Money amount={totalQ} currency="Q" size="md" tone="auto" decimals={0} align="center" containerStyle={s.moneyFill} />
                    </View>
                )}
                {totalUSD !== 0 && (
                    <>
                        <View style={s.accountsDivider} />
                        <View style={s.accountsItem}>
                            <Text style={s.accountsLbl}>NETO USD</Text>
                            <Money amount={totalUSD} currency="USD" size="md" tone="auto" decimals={0} align="center" containerStyle={s.moneyFill} />
                        </View>
                    </>
                )}
                {totalEUR !== 0 && (
                    <>
                        <View style={s.accountsDivider} />
                        <View style={s.accountsItem}>
                            <Text style={s.accountsLbl}>NETO EUR</Text>
                            <Money amount={totalEUR} currency="EUR" size="md" tone="auto" decimals={0} align="center" containerStyle={s.moneyFill} />
                        </View>
                    </>
                )}
                {totalGBP !== 0 && (
                    <>
                        <View style={s.accountsDivider} />
                        <View style={s.accountsItem}>
                            <Text style={s.accountsLbl}>NETO £</Text>
                            <Money amount={totalGBP} currency="£" size="md" tone="auto" decimals={0} align="center" containerStyle={s.moneyFill} />
                        </View>
                    </>
                )}
                {installmentsPendingQ > 0 && (
                    <>
                        <View style={s.accountsDivider} />
                        <View style={s.accountsItem}>
                            <Text style={s.accountsLbl}>VISACUOTAS PEND.</Text>
                            <Money amount={installmentsPendingQ} currency="Q" size="md" tone="warning" decimals={0} align="center" containerStyle={s.moneyFill} />
                        </View>
                    </>
                )}
                {monthlyInst > 0 && (
                    <>
                        <View style={s.accountsDivider} />
                        <View style={s.accountsItem}>
                            <Text style={s.accountsLbl}>CUOTAS/MES</Text>
                            <Money amount={monthlyInst} currency="Q" size="md" tone="warning" decimals={0} align="center" containerStyle={s.moneyFill} />
                        </View>
                    </>
                )}
            </View>

            {/* Mini lista de cuentas */}
            {active.slice(0, 3).map(acc => {
                if (acc.type === "credit") {
                    const accMonthlyTotal = getAccountMonthlyInstallmentTotal(installments, acc.id, settings.exchangeRate, acc.currency);
                    return (
                        <View key={acc.id} style={s.accMiniRow}>
                            <View style={[s.accMiniDot, { backgroundColor: acc.color }]} />
                            <Text style={s.accMiniName} numberOfLines={1}>{acc.name}</Text>
                            {accMonthlyTotal > 0 ? (
                                <Money amount={accMonthlyTotal} currency={acc.currency} size="sm" tone="warning" suffix="/mes" align="right" containerStyle={s.moneyRowEnd} />
                            ) : (
                                <Text style={[s.accMiniVal, { color: C.textMuted }]}>Sin cuotas</Text>
                            )}
                        </View>
                    );
                }
                return (
                    <View key={acc.id} style={s.accMiniRow}>
                        <View style={[s.accMiniDot, { backgroundColor: acc.color }]} />
                        <Text style={s.accMiniName} numberOfLines={1}>{acc.name}</Text>
                        {isBalanceTracked(acc)
                            ? <Money amount={acc.balance} currency={acc.currency} size="sm" tone="auto" align="right" containerStyle={s.moneyRowEnd} />
                            : <Text style={[s.accMiniVal, { color: C.textMuted }]}>Sin saldo</Text>}
                    </View>
                );
            })}
            {active.length > 3 && (
                <Text style={s.widgetMore}>+{active.length - 3} cuentas más →</Text>
            )}

            {/* Alerta visacuotas */}
            {monthlyInst > 0 && (
                <View style={[s.widgetAlert, { backgroundColor: C.warning + "11", borderColor: C.warning + "33" }]}>
                    <Ionicons name="card-outline" size={13} color={C.warning} />
                    <Text style={[s.widgetAlertTxt, { color: C.warning }]}>
                        {`Este mes debes ${formatMoney(monthlyInst, "Q", { decimals: 0 })} en visacuotas`}
                    </Text>
                </View>
            )}
            </GlassCard>
        </TouchableOpacity>
    );
}

// ─────────────────────────────────────────────────────────────
// WIDGET GASTOS FIJOS
// ─────────────────────────────────────────────────────────────
const SHORT_MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
/** «28 oct» (mes abreviado fijo: no depende del locale del dispositivo). */
function formatShortDay(d: Date): string {
    return `${d.getDate()} ${SHORT_MONTHS[d.getMonth()]}`;
}

function FixedExpensesWidget({ fixedExpenses, settings, onPress }: {
    fixedExpenses: FixedExpense[]; settings: UserSettings; onPress: () => void;
}) {
    const active = fixedExpenses.filter(e => e.isActive);
    const paid = active.filter(e => e.isPaid).length;
    const cycle = fixedCycleConfig(settings);
    const now = new Date();
    const pending = active.filter(e => !e.isPaid)
        .map(e => ({ e, due: fixedDueInfo(e, cycle, now).due }))
        .sort((a, b) => a.due.getTime() - b.due.getTime());
    const overdue = pending.filter(p => isFixedExpenseOverdue(p.e, cycle, now));
    if (active.length === 0) return null;

    return (
        <TouchableOpacity style={s.glassOuter} onPress={onPress} activeOpacity={0.8}>
            <GlassCard contentStyle={s.widgetCard}>
            <View style={s.widgetHeader}>
                <Ionicons name="calendar-outline" size={18} color={C.primaryLight} />
                <Text style={s.widgetTitle}>Gastos fijos del período</Text>
                <View style={[s.widgetBadge, { backgroundColor: overdue.length > 0 ? C.danger + "22" : C.income + "22" }]}>
                    <Text style={[s.widgetBadgeTxt, { color: overdue.length > 0 ? C.danger : C.income }]}>
                        {paid}/{active.length}
                    </Text>
                </View>
            </View>
            <AnimBar pct={active.length > 0 ? (paid / active.length) * 100 : 0} color={paid === active.length ? C.income : C.primary} />
            {overdue.length > 0 && (
                <View style={s.overdueRow}>
                    <Ionicons name="warning-outline" size={13} color={C.danger} />
                    <Text style={s.overdueTxt}>{plural(overdue.length, "gasto vencido", "gastos vencidos")} sin pagar</Text>
                </View>
            )}
            {pending.slice(0, 2).map(({ e, due }) => (
                <View key={e.id} style={s.widgetItem}>
                    <Ionicons name="ellipse-outline" size={12} color={C.textMuted} style={{ marginRight: 8 }} />
                    <Text style={s.widgetItemTxt} numberOfLines={1}>{e.name}</Text>
                    <Money amount={e.amount} currency={e.currency} size="sm" tone="neutral" decimals={Number.isInteger(e.amount) ? 0 : 2} align="right" containerStyle={[s.moneyRowEnd, { marginRight: 8 }]} />
                    <Text style={s.widgetItemDay}>vence {formatShortDay(due)}</Text>
                </View>
            ))}
            {pending.length > 2 && <Text style={s.widgetMore}>+{pending.length - 2} más →</Text>}
            </GlassCard>
        </TouchableOpacity>
    );
}

// ─────────────────────────────────────────────────────────────
// WIDGET METAS
// ─────────────────────────────────────────────────────────────
function GoalsWidget({ goals, onPress }: { goals: SavingsGoal[]; onPress: () => void }) {
    const active = goals.filter(g => !g.isCompleted);
    if (active.length === 0) return null;
    return (
        <TouchableOpacity style={s.glassOuter} onPress={onPress} activeOpacity={0.8}>
            <GlassCard contentStyle={s.widgetCard}>
            <View style={s.widgetHeader}>
                <Ionicons name="trophy-outline" size={18} color={C.primaryLight} />
                <Text style={s.widgetTitle}>Metas de Ahorro</Text>
                <Text style={[s.widgetBadgeTxt, { color: C.accent }]}>{active.length} activa{active.length > 1 ? "s" : ""}</Text>
            </View>
            {active.slice(0, 2).map(goal => {
                const pct = Math.min((goal.currentAmount / goal.targetAmount) * 100, 100);
                return (
                    <View key={goal.id} style={{ marginBottom: 10 }}>
                        <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 4 }}>
                            <Text style={s.widgetItemTxt}>{goal.name}</Text>
                            <Text style={[s.widgetItemAmt, { color: goal.color }]}>{Math.round(pct)}%</Text>
                        </View>
                        <AnimBar pct={pct} color={goal.color} />
                    </View>
                );
            })}
            {active.length > 2 && <Text style={s.widgetMore}>+{active.length - 2} metas más →</Text>}
            </GlassCard>
        </TouchableOpacity>
    );
}

// ─────────────────────────────────────────────────────────────
// BRIEFING CFO
// ─────────────────────────────────────────────────────────────
function BriefingCard({ text, loading }: { text: string; loading: boolean }) {
    const fadeAnim = useRef(new Animated.Value(0)).current;
    useEffect(() => {
        if (!loading && text) {
            Animated.timing(fadeAnim, { toValue: 1, duration: 600, useNativeDriver: true }).start();
        }
    }, [loading, text]);

    return (
        <Animated.View style={[s.glassOuter, { opacity: loading ? 1 : fadeAnim }]}>
            <GlassCard leftAccentColor={C.primary} contentStyle={s.briefingCard}>
                <View style={s.briefingHeader}>
                    <Ionicons name="sparkles-outline" size={16} color={C.primaryLight} />
                    <Text style={s.briefingTitle}>CFO Intelligence</Text>
                    <View style={s.briefingBadge}><Text style={s.briefingBadgeTxt}>AI</Text></View>
                </View>
                <Text style={loading ? s.briefingLoading : s.briefingText}>
                    {loading ? "Analizando tu situación financiera..." : text}
                </Text>
            </GlassCard>
        </Animated.View>
    );
}

// ─────────────────────────────────────────────────────────────
// ORBE AMBIENTAL
// ─────────────────────────────────────────────────────────────
const AmbientOrb = React.memo(function AmbientOrb({ size, color, style }: { size: number; color: string; style?: any }) {
    return (
        <View pointerEvents="none" renderToHardwareTextureAndroid style={[{ position: "absolute" }, style]}>
            <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color, opacity: 0.045 }} />
            <View style={{ position: "absolute", width: size * 0.72, height: size * 0.72, borderRadius: (size * 0.72) / 2, backgroundColor: color, opacity: 0.045, top: (size - size * 0.72) / 2, left: (size - size * 0.72) / 2 }} />
            <View style={{ position: "absolute", width: size * 0.45, height: size * 0.45, borderRadius: (size * 0.45) / 2, backgroundColor: color, opacity: 0.045, top: (size - size * 0.45) / 2, left: (size - size * 0.45) / 2 }} />
        </View>
    );
});

// ─────────────────────────────────────────────────────────────
// MODAL — CÓMO SE CALCULA EL SCORE (vidrio, no Alert nativo)
// ─────────────────────────────────────────────────────────────
const SCORE_FACTOR_LABEL: Record<ScoreFactor["id"], string> = {
    savings: "Tasa de ahorro",
    budget: "Presupuesto del período",
    fixed: "Gastos fijos",
    accounts: "Cuentas activas",
};
const SCORE_FACTOR_COLOR: Record<ScoreFactor["state"], string> = {
    good: C.income, ok: C.warning, bad: C.danger, pending: C.textMuted,
};
const SCORE_FACTOR_ICON: Record<ScoreFactor["state"], "checkmark-circle" | "remove-circle" | "close-circle" | "time"> = {
    good: "checkmark-circle", ok: "remove-circle", bad: "close-circle", pending: "time",
};

function ScoreInfoModal({ visible, result, periodLabel, onClose }: { visible: boolean; result: ScoreResult; periodLabel: string; onClose: () => void }) {
    const score = result.score;
    const color = score >= 80 ? C.income : score >= 60 ? C.accent : score >= 40 ? C.warning : C.danger;
    return (
        <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
            <View style={ni.overlay}>
                <GlassCard radius={20} style={ni.card} contentStyle={ni.content} blur={false}>
                    <View style={ni.iconWrap}>
                        <Ionicons name="shield-checkmark-outline" size={22} color={C.primaryLight} />
                    </View>
                    <Text style={ni.title}>Tu score financiero</Text>
                    <View style={si.scoreRow}>
                        {score >= 60 ? <GradientText text={String(score)} style={si.scoreValue} /> : <Text style={[si.scoreValue, { color }]}>{score}</Text>}
                        <Text style={si.scoreMax}>/100</Text>
                    </View>
                    <Text style={ni.body}>{`Empieza en 50 y se ajusta con lo que registras en tu período actual (${periodLabel}), no con el mes calendario.`}</Text>

                    {result.factors.map(f => (
                        <View key={f.id} style={si.factor}>
                            <Ionicons name={SCORE_FACTOR_ICON[f.state]} size={16} color={SCORE_FACTOR_COLOR[f.state]} style={si.factorIcon} />
                            <View style={{ flex: 1 }}>
                                <View style={si.factorHead}>
                                    <Text style={[ni.rowLabel, { flex: 1 }]}>{SCORE_FACTOR_LABEL[f.id].toUpperCase()}</Text>
                                    <Text style={[si.points, { color: SCORE_FACTOR_COLOR[f.state] }]}>{f.points > 0 ? `+${f.points}` : String(f.points)}</Text>
                                </View>
                                <Text style={ni.bullet}>{f.text}</Text>
                            </View>
                        </View>
                    ))}

                    <Text style={ni.footnote}>El resultado va de 0 a 100. Las transferencias entre tus cuentas y los movimientos en otras monedas no cuentan.</Text>

                    <TouchableOpacity style={ni.btn} onPress={onClose}>
                        <Text style={ni.btnTxt}>Entendido</Text>
                    </TouchableOpacity>
                </GlassCard>
            </View>
        </Modal>
    );
}

const si = StyleSheet.create({
    scoreRow: { flexDirection: "row", alignItems: "flex-end", marginBottom: 8 },
    scoreValue: { fontSize: 32, fontWeight: "900", lineHeight: 38 },
    scoreMax: { color: C.textMuted, fontSize: 14, marginLeft: 2, marginBottom: 4 },
    factor: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginTop: 8 },
    factorIcon: { marginTop: 1 },
    factorHead: { flexDirection: "row", alignItems: "center", gap: 8 },
    points: { fontSize: 13, fontWeight: "900" },
});

// ─────────────────────────────────────────────────────────────
// MODAL — INFO DE PATRIMONIO TOTAL (vidrio, no Alert nativo)
// ─────────────────────────────────────────────────────────────
function NetWorthInfoModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
    return (
        <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
            <View style={ni.overlay}>
                <GlassCard radius={20} style={ni.card} contentStyle={ni.content} blur={false}>
                    <View style={ni.iconWrap}>
                        <Ionicons name="business-outline" size={22} color={C.primaryLight} />
                    </View>
                    <Text style={ni.title}>Patrimonio Total</Text>
                    <Text style={ni.body}>El Patrimonio Total suma lo que tienes en tus cuentas que llevan saldo. Si ninguna lo lleva, es un estimado: tus ahorros externos (Ajustes) más tus ingresos menos tus gastos registrados.</Text>

                    <View style={ni.row}>
                        <Ionicons name="checkmark-circle" size={15} color={C.income} />
                        <Text style={ni.rowLabel}>INCLUYE</Text>
                    </View>
                    <Text style={ni.bullet}>• Saldo en cuentas de ahorro</Text>
                    <Text style={ni.bullet}>• Efectivo disponible</Text>
                    <Text style={ni.bullet}>• Saldo de cuentas bancarias e inversiones que lo llevan</Text>

                    <View style={ni.row}>
                        <Ionicons name="close-circle" size={15} color={C.danger} />
                        <Text style={ni.rowLabel}>NO INCLUYE</Text>
                    </View>
                    <Text style={ni.bullet}>• Cuentas «Sin seguimiento» (no llevan saldo)</Text>
                    <Text style={ni.bullet}>• Saldo deudor de tarjetas de crédito</Text>
                    <Text style={ni.bullet}>• Pendiente de visacuotas</Text>
                    <Text style={ni.bullet}>• Ahorros externos, mientras alguna cuenta lleve saldo</Text>

                    <Text style={ni.footnote}>
                        Los compromisos de crédito (tarjetas y visacuotas) se muestran por separado, debajo del patrimonio, para no mezclar lo que tienes con lo que debes.
                    </Text>

                    <TouchableOpacity style={ni.btn} onPress={onClose}>
                        <Text style={ni.btnTxt}>Entendido</Text>
                    </TouchableOpacity>
                </GlassCard>
            </View>
        </Modal>
    );
}

const ni = StyleSheet.create({
    overlay: { flex: 1, backgroundColor: C.overlayScrim, alignItems: "center", justifyContent: "center", padding: 24 },
    card: { width: "100%", maxWidth: 380, backgroundColor: C.cardHigh },
    content: { padding: 22 },
    iconWrap: { width: 40, height: 40, borderRadius: 12, backgroundColor: C.primary + "22", borderWidth: 1, borderColor: C.primary + "44", alignItems: "center", justifyContent: "center", marginBottom: 12 },
    title: { color: C.text, fontSize: 18, fontWeight: "900", marginBottom: 8 },
    body: { color: C.textSub, fontSize: 13, lineHeight: 19, marginBottom: 14 },
    row: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4, marginBottom: 4 },
    rowLabel: { color: C.textMuted, fontSize: 11, fontWeight: "900", letterSpacing: 1 },
    bullet: { color: C.textSub, fontSize: 13, lineHeight: 19, marginLeft: 4 },
    footnote: { color: C.textMuted, fontSize: 12, lineHeight: 18, marginTop: 14 },
    btn: { backgroundColor: C.primary, borderRadius: 12, paddingVertical: 13, alignItems: "center", marginTop: 18 },
    btnTxt: { color: C.onPrimary, fontSize: 14, fontWeight: "900" },
});

// ─────────────────────────────────────────────────────────────
// SEMÁFORO DE CAPACIDAD DE PAGO (chip + detalle en vidrio, no Alert nativo)
// ─────────────────────────────────────────────────────────────
const TONE_COLOR: Record<CapacityTone, string> = { green: C.success, amber: C.warning, red: C.danger };

function CapacityChip({ cap, onPress }: { cap: CapacityResult; onPress: () => void }) {
    const color = TONE_COLOR[capacityTone(cap.level)];
    const text = capacityChipText(cap.ratio);
    return (
        <GlassCard radius={16} blur={false} leftAccentColor={color} style={s.glassOuter} contentStyle={cs.chipContent}>
            <TouchableOpacity
                onPress={onPress}
                activeOpacity={0.75}
                style={cs.chipRow}
                accessibilityRole="button"
                accessibilityLabel={`${text}. ${capacityLevelLabel(cap.level)}. Toca para ver el detalle`}
            >
                <View style={[cs.dot, { backgroundColor: color }]} />
                <View style={cs.chipTextWrap}>
                    <Text style={cs.chipTitle}>{text}</Text>
                    <Text style={cs.chipSub} numberOfLines={2}>
                        {`${cap.cardName} · vence el ${fmtDM(cap.due)} (${dueInText(cap.daysToDue)}) · ${capacityLevelLabel(cap.level)}`}
                    </Text>
                </View>
                <Ionicons name="chevron-forward" size={16} color={C.textMuted} />
            </TouchableOpacity>
        </GlassCard>
    );
}

function CapacityDetailModal({ cap, onClose }: { cap: CapacityResult; onClose: () => void }) {
    const color = TONE_COLOR[capacityTone(cap.level)];
    const p = cap.parts;
    const gap = cap.resources - cap.committed;
    const row = (label: string, value: string, strong = false) => (
        <View style={cs.row}>
            <Text style={[cs.rowLabel, strong && cs.rowStrong]}>{label}</Text>
            <Text style={[cs.rowValue, strong && cs.rowStrong]}>{value}</Text>
        </View>
    );
    return (
        <Modal visible transparent animationType="fade" onRequestClose={onClose}>
            <View style={ni.overlay}>
                <GlassCard radius={20} style={ni.card} contentStyle={ni.content} blur={false}>
                    <View style={[ni.iconWrap, { borderColor: color + "66", backgroundColor: color + "22" }]}>
                        <Ionicons name="speedometer-outline" size={22} color={color} />
                    </View>
                    <Text style={ni.title}>{`Capacidad de pago: ${capacityPct(cap.ratio)}%`}</Text>
                    <Text style={ni.body}>
                        {`${capacityLevelLabel(cap.level)}. El pago de ${cap.cardName} vence el ${fmtDM(cap.due)} (${dueInText(cap.daysToDue)}). Es la tarjeta con el pago más próximo.`}
                    </Text>

                    <Text style={cs.group}>LO QUE TENDRÁS</Text>
                    {cap.basis === "balances" ? (
                        <>
                            {row("Saldos de tus cuentas", formatMoney(p.balances, "Q"))}
                            {row("Ingresos esperados antes del pago", formatMoney(p.expectedIncome, "Q"))}
                        </>
                    ) : (
                        row("Ingreso declarado que te queda del período", formatMoney(p.declared, "Q"))
                    )}
                    {row("Total", formatMoney(cap.resources, "Q"), true)}

                    <Text style={cs.group}>LO QUE DEBES HASTA ESA FECHA</Text>
                    {row(p.statementIsEstimated ? "Estado de la tarjeta (estimado)" : "Estado de la tarjeta", formatMoney(p.statementTotal, "Q"))}
                    {p.fixed > 0 && row("Gastos fijos por pagar", formatMoney(p.fixed, "Q"))}
                    {p.otherDebts > 0 && row("Otras tarjetas y préstamos", formatMoney(p.otherDebts, "Q"))}
                    {row("Total comprometido", formatMoney(cap.committed, "Q"), true)}

                    <Text style={[cs.result, { color }]}>
                        {gap >= 0
                            ? `Te quedarían ${formatMoney(gap, "Q")} libres.`
                            : `Te faltarían ${formatMoney(Math.abs(gap), "Q")}.`}
                    </Text>
                    <Text style={ni.footnote}>
                        {capacityBasisText(cap.basis)}
                        {p.installmentsIncluded > 0 ? ` Las cuotas de visacuotas de este ciclo (${formatMoney(p.installmentsIncluded, "Q")}) ya van dentro del estado: no se suman dos veces.` : ""}
                    </Text>
                    {p.statementIsEstimated && (
                        <Text style={ni.footnote}>
                            El estado de la tarjeta es estimado y puede quedarse corto: escribe el monto real en Cuentas para que este cálculo sea exacto.
                        </Text>
                    )}

                    <TouchableOpacity style={ni.btn} onPress={onClose} accessibilityRole="button">
                        <Text style={ni.btnTxt}>Entendido</Text>
                    </TouchableOpacity>
                </GlassCard>
            </View>
        </Modal>
    );
}

const cs = StyleSheet.create({
    chipContent: { paddingVertical: 12, paddingHorizontal: 14 },
    chipRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44 },
    dot: { width: 12, height: 12, borderRadius: 6 },
    chipTextWrap: { flex: 1, flexShrink: 1 },
    chipTitle: { color: C.textPrimary, fontSize: 13, fontWeight: "800" },
    chipSub: { color: C.textSub, fontSize: 11, marginTop: 2, lineHeight: 15 },
    group: { color: C.textMuted, fontSize: 11, fontWeight: "900", letterSpacing: 1, marginTop: 12, marginBottom: 4 },
    row: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 10, paddingVertical: 3 },
    rowLabel: { color: C.textSub, fontSize: 13, flex: 1, flexShrink: 1 },
    rowValue: { color: C.text, fontSize: 13, fontWeight: "700", flexShrink: 0 },
    rowStrong: { color: C.textPrimary, fontWeight: "900" },
    result: { fontSize: 14, fontWeight: "900", marginTop: 12 },
});

// ─────────────────────────────────────────────────────────────
// DASHBOARD PRINCIPAL
// ─────────────────────────────────────────────────────────────
interface Props {
    transactions: Transaction[];
    settings: UserSettings;
    fixedExpenses: FixedExpense[];
    categoryBudgets: CategoryBudget[];
    savingsGoals: SavingsGoal[];
    accounts: Account[];
    creditInstallments: CreditInstallment[];
    onRefresh: () => void;
    refreshing: boolean;
    onNavigateBudget?: () => void;
    /** Abre Presupuesto → Ingresos (desde la guía «Enseñarle a la app tu pago»); `openForm` abre la fuente nueva. */
    onNavigateIncome?: (openForm: boolean) => void;
    /** Abre Cuentas; `editAccountId` abre ya la edición de esa cuenta (guía: corte y pago de la tarjeta). */
    onNavigateAccounts?: (opts?: { editAccountId?: string }) => void;
    /** Resultado de la última sincronización automática (alimenta el aviso bajo el encabezado). */
    smsAutoResult?: SyncResult | null;
    onDismissSmsAuto?: () => void;
    /** Contador que sube cuando el onboarding pide la importación guiada de SMS (3 meses). */
    syncRequest?: number;
    /** Abre Ajustes enfocando una sección (desde la tarjeta «Guía y primeros pasos»). */
    onNavigateSettings?: (section: GuideSettingsSection) => void;
}

// Última petición de importación atendida: sobrevive a que el Dashboard se desmonte al cambiar de pestaña.
let lastHandledSyncRequest = 0;

// Texto del aviso de sincronización automática; null si no hay nada que decir.
function buildAutoNotice(r: SyncResult): { text: string; variant: "success" | "warning"; actionLabel: "Ver" | "Revisar" } | null {
    const fresh = r.transactions.length + r.installments.length;
    const pending = countPending(r);
    if (fresh === 0 && pending === 0) return null;
    if (pending === 0) {
        return {
            text: `${fresh} ${fresh === 1 ? "movimiento nuevo importado" : "movimientos nuevos importados"}`,
            variant: "success",
            actionLabel: "Ver",
        };
    }
    const toReview = `${pending} por revisar`;
    return {
        text: fresh > 0 ? `${fresh} ${fresh === 1 ? "nuevo" : "nuevos"} · ${toReview}` : toReview,
        variant: "warning",
        actionLabel: "Revisar",
    };
}

export default function DashboardScreen({
    transactions, settings, fixedExpenses, categoryBudgets,
    savingsGoals, accounts, creditInstallments,
    onRefresh, refreshing, onNavigateBudget, onNavigateIncome, onNavigateAccounts,
    smsAutoResult, onDismissSmsAuto, syncRequest, onNavigateSettings,
}: Props) {
    const glass = useGlassDialog();
    const undo = useUndoLastSync(onRefresh);
    const insets = useSafeAreaInsets();
    const now = new Date();

    const briefingRef = useTutorialRef('briefing_card');
    const scoreRef = useTutorialRef('score_card');
    const syncRef = useTutorialRef('sync_btn');
    const accountsRef = useTutorialRef('accounts_widget');
    const headerRef = useTutorialRef('dash_header');
    const netWorthRef = useTutorialRef('dash_networth');
    const balanceQRef = useTutorialRef('dash_balance_q');
    const budgetRef = useTutorialRef('dash_budget');
    const fixedRef = useTutorialRef('dash_fixed');
    const recentRef = useTutorialRef('dash_recent');
    const capacityRef = useTutorialRef('dash_capacity');
    const pendingTransfersRef = useTutorialRef('dash_pending_transfers');
    const tutScroll = useTutorialScroll('dashboard');

    // ── PERÍODO FINANCIERO REAL ───────────────────────────────
    const period: FinancialPeriod = getCurrentFinancialPeriod(settings);

    const [briefing, setBriefing] = useState("");
    const [briefingLoading, setBriefingLoading] = useState(true);
    const [syncing, setSyncing] = useState(false);
    const [showNetWorthInfo, setShowNetWorthInfo] = useState(false);
    const [showScoreInfo, setShowScoreInfo] = useState(false);
    const [dialog, setDialog] = useState<SyncDialogState | null>(null);
    const [showPending, setShowPending] = useState(false);
    const [pendingResult, setPendingResult] = useState<SyncResult | null>(null);
    const [showInbox, setShowInbox] = useState(false);
    const [inboxCount, setInboxCount] = useState(0);
    const [showPeriodSheet, setShowPeriodSheet] = useState(false);
    const [showPeriodNotice, setShowPeriodNotice] = useState(false);
    const [incomeSources, setIncomeSources] = useState<IncomeSource[]>([]);
    const [showCapacity, setShowCapacity] = useState(false);
    const [showTransferQ, setShowTransferQ] = useState(false);

    // Semáforo de capacidad de pago: la tarjeta con el pago más próximo. Las fuentes de ingreso no llegan por props.
    useEffect(() => {
        let cancelled = false;
        StorageService.getIncomeSources().then(l => { if (!cancelled) setIncomeSources(l); }).catch(() => { });
        return () => { cancelled = true; };
    }, [transactions.length, accounts]);
    const capacity: CapacityResult | null = useMemo(() => {
        try {
            const cards = accounts.filter(a => a.isActive && a.type === "credit" && !!a.cutoffDay && !!a.paymentDueDay);
            if (cards.length === 0) return null;
            const ctx: CapacityContext = {
                now: new Date(),
                accounts, txs: transactions, insts: creditInstallments, fixed: fixedExpenses, sources: incomeSources,
                exchangeRate: settings.exchangeRate, monthlyIncome: settings.monthlyIncome,
                payRules: sanitizePayRules(settings.payRules), cycle: fixedCycleConfig(settings),
                paymentCycle: settings.paymentCycle,
                periodAt: d => {
                    const fp = getCurrentFinancialPeriod(settings, d);
                    return { start: fp.start, end: fp.end, nextStart: fp.nextStart };
                },
            };
            let best: CapacityResult | null = null;
            for (const c of cards) {
                const r = capacityFor(c, ctx);
                if (r && (!best || r.due.getTime() < best.due.getTime())) best = r;
            }
            return best;
        } catch (e) {
            console.warn("[Dashboard] capacidad de pago:", e);
            return null;
        }
    }, [accounts, transactions, creditInstallments, fixedExpenses, incomeSources, settings]);

    // Aviso único: el período ahora puede empezar antes (fin de semana, feriado o sueldo adelantado).
    // Solo mensual/quincenal y solo si el inicio efectivo del período actual difiere del nominal.
    const periodShifted = (settings.paymentCycle === "monthly" || settings.paymentCycle === "biweekly")
        && period.startSource !== "nominal";
    useEffect(() => {
        if (!periodShifted) return;
        let cancelled = false;
        StorageService.getNotificationState().then(async st => {
            if (cancelled || st.periodRulesNoticeShown) return;
            setShowPeriodNotice(true);
            await StorageService.markPeriodRulesNoticeShown();
        }).catch(() => { });
        return () => { cancelled = true; };
    }, [periodShifted]);

    useEffect(() => {
        const load = async () => {
            setBriefingLoading(true);
            const text = await NotificationService.getDailyBriefing(settings, transactions, categoryBudgets, fixedExpenses);
            setBriefing(text);
            setBriefingLoading(false);
        };
        load();
    }, [transactions.length, settings.budgetLimit, settings.paymentCycle, settings.userName]);

    const smsEnabled = isSmsFeatureOn(settings);
    useEffect(() => {
        if (!smsEnabled) { setInboxCount(0); return; }
        let cancelled = false;
        StorageService.getSmsInbox().then(i => { if (!cancelled) setInboxCount(i.length); });
        return () => { cancelled = true; };
    }, [smsEnabled]);

    // ── Flujo de sincronización SMS (GlassDialog, sin Alert nativo) ──
    // Android no maneja bien dos Modal a la vez: se cierra uno y se abre el otro con una pausa.
    const SWITCH_DELAY_MS = 250;
    const closeDialog = () => setDialog(null);
    const afterDialogClosed = (fn: () => void) => {
        setDialog(null);
        setTimeout(fn, SWITCH_DELAY_MS);
    };
    const openSystemSettings = () => {
        afterDialogClosed(() => { Linking.openSettings().catch(() => { }); });
    };

    const openPending = (result: SyncResult) => {
        setPendingResult(result);
        afterDialogClosed(() => setShowPending(true));
    };

    const showSmsUnavailable = () => setDialog({
        variant: "warning",
        icon: "construct-outline",
        title: "Función no disponible",
        message: "Esta versión de la app no incluye el lector de SMS (por ejemplo, en Expo Go). Instala la app compilada (APK) para usar la sincronización.",
    });

    const showSmsPermissionDenied = () => setDialog({
        variant: "warning",
        icon: "chatbubble-ellipses-outline",
        title: "Permiso de SMS necesario",
        message: "Sin este permiso BudgetMaster no puede detectar tus movimientos bancarios. Todo se procesa en tu teléfono y solo se leen mensajes de bancos.",
        footnote: "También puedes pegar un SMS en Agregar → Pegar SMS.",
        actions: [
            { label: "Reintentar", kind: "primary", onPress: () => afterDialogClosed(() => { void handleSmsSync(); }) },
            { label: "Abrir ajustes", kind: "secondary", onPress: openSystemSettings },
            { label: "Ahora no", kind: "secondary", onPress: closeDialog },
        ],
    });

    const showSmsPermissionBlocked = (perm: SmsPermissionDetail) => {
        const { message, steps, footnote } = smsPermissionHelp(perm);
        setDialog({
            variant: "warning",
            icon: "lock-closed-outline",
            title: "Permiso de SMS bloqueado",
            message,
            steps,
            footnote,
            actions: [
                { label: "Abrir ajustes", kind: "primary", onPress: openSystemSettings },
                { label: "Cancelar", kind: "secondary", onPress: closeDialog },
            ],
        });
    };

    const showSyncResult = (result: SyncResult) => {
        const { stats, footnote } = buildSyncStats(result);
        const imported = result.transactions.length + result.installments.length;
        const pending = countPending(result);

        const actions: GlassDialogProps["actions"] = [];
        if (pending > 0) {
            actions.push({
                label: `Revisar (${pending})`,
                kind: "secondary",
                icon: "shield-checkmark-outline",
                onPress: () => openPending(result),
            });
        }
        if (result.batchId) {
            actions.push({
                label: "Deshacer",
                kind: "secondary",
                icon: "arrow-undo-outline",
                onPress: () => afterDialogClosed(() => { void undo.requestUndo(); }),
            });
        }
        actions.push({ label: "Listo", kind: "primary", onPress: closeDialog });

        if (imported > 0) {
            setDialog({
                variant: "success",
                icon: "cloud-done-outline",
                title: "Sincronización completa",
                highlight: { value: String(result.stats.imported + result.stats.installments), caption: "movimientos importados" },
                stats,
                footnote,
                actions,
            });
        } else {
            setDialog({
                variant: "info",
                icon: "checkmark-done-outline",
                title: "Todo al día",
                message: "No encontramos movimientos nuevos para importar.",
                stats,
                footnote,
                actions,
            });
        }
    };

    const handleSmsSync = async (mode: Exclude<SmsSyncMode, "auto"> = "manual") => {
        if (syncing) return;

        if (Platform.OS !== 'android') {
            setDialog({
                variant: "info",
                icon: "phone-portrait-outline",
                title: "Solo en Android",
                message: "La sincronización de SMS solo funciona en Android.",
            });
            return;
        }

        if (!SmsService.isSmsModuleAvailable()) {
            showSmsUnavailable();
            return;
        }

        const perm = await SmsService.requestReadSmsPermissionDetailed();
        if (perm.status === 'never_ask_again') {
            showSmsPermissionBlocked(perm);
            return;
        }
        if (perm.status !== 'granted') {
            showSmsPermissionDenied();
            return;
        }

        setSyncing(true);
        try {
            const result = await SmsService.syncBankSms({ mode });
            setInboxCount(result.inbox.length);
            showSyncResult(result);
            if (result.transactions.length > 0 || result.installments.length > 0 || result.fixedAutoMarked.length > 0) onRefresh();
            void undo.reload();
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            if (msg === 'SMS_PERMISSION_DENIED') {
                showSmsPermissionDenied();
            } else if (msg === 'SMS_MODULE_UNAVAILABLE') {
                showSmsUnavailable();
            } else {
                setDialog({
                    variant: "error",
                    icon: "warning-outline",
                    title: "No se pudo sincronizar",
                    message: "No se pudieron leer los SMS. Intenta de nuevo.",
                    footnote: `Detalle técnico: ${msg}`,
                });
            }
        } finally {
            setSyncing(false);
        }
    };

    // Pulsación larga del botón: relee los últimos 3 meses (con confirmación previa).
    const confirmFullSync = async () => {
        if (syncing) return;
        const ok = await glass.confirm({
            variant: "info",
            icon: "sync-outline",
            title: "Sincronizar todo",
            message: "Volver a leer los últimos 3 meses. Puede tardar unos segundos.",
            confirmLabel: "Sincronizar",
            destructive: false,
        });
        if (ok) void handleSmsSync("full");
    };

    // Importación guiada pedida por el onboarding (una sola vez por petición).
    useEffect(() => {
        if (!syncRequest || syncRequest <= lastHandledSyncRequest) return;
        lastHandledSyncRequest = syncRequest;
        void handleSmsSync("full");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [syncRequest]);

    // Aviso de la sincronización automática (Ver / Revisar). Se descarta al abrirlo.
    const autoNotice = smsAutoResult ? buildAutoNotice(smsAutoResult) : null;
    const onAutoNoticeAction = () => {
        if (!smsAutoResult) return;
        const r = smsAutoResult;
        onDismissSmsAuto?.();
        if (countPending(r) > 0) {
            setPendingResult(r);
            setShowPending(true);
        } else {
            showSyncResult(r);
        }
    };

    // ── Transacciones del PERÍODO FINANCIERO (no del mes calendario) ──
    // Mismas cifras que los avisos y el widget: por día local (txsInPeriod) y sin traslados entre cuentas (spentQOf/incomeQOf).
    const periodTx = txsInPeriod(transactions, period.start, period.end);
    const prevTx = txsInPeriod(transactions, period.prevStart, period.prevEnd);

    const incomeQ = incomeQOf(periodTx);
    const expenseQ = spentQOf(periodTx);
    const incomeUSD = periodTx.filter(t => t.type === "income" && t.currency === "USD" && !isTransferLike(t)).reduce((s, t) => s + t.amount, 0);
    const expenseUSD = periodTx.filter(t => t.type === "expense" && t.currency === "USD" && !isTransferLike(t)).reduce((s, t) => s + t.amount, 0);
    const hasUSD = incomeUSD > 0 || expenseUSD > 0;

    // Comparativa con período anterior
    const prevExpenseQ = spentQOf(prevTx);
    const periodDiff = prevExpenseQ > 0 ? expenseQ - prevExpenseQ : 0;
    const periodDiffPct = prevExpenseQ > 0 ? Math.abs(periodDiff / prevExpenseQ) * 100 : 0;

    // Patrimonio total
    // El saldo es opcional: solo cuentan las cuentas que lo llevan (modo distinto de 'none'). Sin ninguna, se estima.
    const hasAccounts = accounts.some(a => a.isActive && a.type !== "credit" && isBalanceTracked(a));
    const { totalQ: accNetQ, totalUSD: accNetUSD, totalEUR: accNetEUR, totalGBP: accNetGBP } = calcNetWorthFromAccounts(accounts.filter(a => a.isActive), settings.exchangeRate);
    const allIncQ = transactions.filter(t => countsAsIncome(t) && (t.currency === "Q" || !t.currency)).reduce((s, t) => s + t.amount, 0);
    const allExpQ = transactions.filter(t => countsAsExpense(t) && (t.currency === "Q" || !t.currency)).reduce((s, t) => s + t.amount, 0);
    const netQ = hasAccounts ? accNetQ : (settings.externalSavings || 0) + (allIncQ - allExpQ);
    const netUSD = hasAccounts ? accNetUSD : (settings.externalSavingsUSD || 0);
    const netEUR = hasAccounts ? accNetEUR : 0;
    const netGBP = hasAccounts ? accNetGBP : 0;
    const { installmentsPendingQ: totalInstallmentsPendingQ } = calcCreditCommitments(creditInstallments, settings.exchangeRate);
    const totalCreditCommitmentsQ = totalInstallmentsPendingQ;

    // Score del PERÍODO de pago (no el mes calendario). El presupuesto es mensual: se mide contra el del período.
    const budgetPeriod = periodBudgetLimit(settings);
    const scoreResult = computeFinancialScore({
        transactions, window: period, budgetForPeriod: budgetPeriod, fixedExpenses,
        activeAccountsCount: accounts.filter(a => a.isActive).length,
    });
    const daysLeft = getDaysUntilNextPayment(settings);
    const firstName = (settings.userName ?? '').trim().split(/\s+/)[0] || '';

    // Gráfica: últimos 6 meses calendario (por diseño)
    const month = now.getMonth();
    const year = now.getFullYear();
    const months = Array.from({ length: 6 }, (_, i) => {
        const d = new Date(year, month - (5 - i), 1);
        return { label: d.toLocaleDateString("es-GT", { month: "short" }), month: d.getMonth(), year: d.getFullYear() };
    });
    const chartData = months.map(mo =>
        transactions.filter(t =>
            countsAsExpense(t) && (t.currency === "Q" || !t.currency) &&
            new Date(t.date).getMonth() === mo.month && new Date(t.date).getFullYear() === mo.year
        ).reduce((s, t) => s + t.amount, 0)
    );

    const recent = [...transactions].sort((a, b) => +new Date(b.date) - +new Date(a.date)).slice(0, 5);
    const smsOn = isSmsFeatureOn(settings);

    // D-1: transferencias de SMS sin destino del período: no cuentan en el anillo hasta que se aclaren.
    const pending = pendingTransfersOf(periodTx);
    const pendingText = (() => {
        const usd = pending.outUSD + pending.inUSD;
        return `Por aclarar: ${formatMoney(pending.outQ + pending.inQ, "Q")}${usd > 0 ? ` · ${formatMoney(usd, "USD")}` : ""}. Son transferencias que todavía no cuentan como gasto ni como ingreso.`;
    })();
    // «Aclarar»: el Centro de revisión completo si se puede (SMS y 2 cuentas); si no, directo a las preguntas.
    const openPendingTransfers = () => {
        if (smsOn && movableAccounts(accounts).length >= 2) {
            setPendingResult(null);
            setShowPending(true);
        } else {
            setShowTransferQ(true);
        }
    };

    return (
        <View style={s.root}>
            <AmbientOrb size={280} color={C.primary} style={s.orbA} />
            <AmbientOrb size={300} color={C.primaryLight} style={s.orbB} />
            <AmbientOrb size={240} color={C.primary} style={s.orbC} />
            <ScrollView
            {...tutScroll}
            style={[s.screen, { paddingTop: insets.top + 12 }]}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={C.primary} />}
            showsVerticalScrollIndicator={false}
        >
            {/* HEADER */}
            <View style={s.header} ref={headerRef} collapsable={false}>
                {/* Fila 1: logo, saludo (solo el primer nombre), ayuda y sincronización */}
                <View style={s.headerTop}>
                    <View style={s.logoBox}>
                        <Ionicons name="wallet-outline" size={22} color={C.onPrimary} />
                    </View>
                    <Text style={s.greeting} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                        {firstName ? `Hola, ${firstName}` : "Hola"}
                    </Text>
                    <HelpButton tutorialId="tutorial_inicio" />
                    {smsOn && (
                        <View ref={syncRef} collapsable={false}>
                            <TouchableOpacity
                                onPress={() => { void handleSmsSync(); }}
                                onLongPress={() => { void confirmFullSync(); }}
                                delayLongPress={500}
                                style={s.syncBtn}
                                disabled={syncing}
                                accessibilityRole="button"
                                accessibilityLabel="Sincronizar SMS"
                                accessibilityHint="Mantén presionado para volver a leer los últimos 3 meses"
                            >
                                <View pointerEvents="none" style={s.syncGlass}>
                                    <View style={s.syncOrbOuter} />
                                    <View style={s.syncOrbInner} />
                                    <GlassBackground radius={20} intensity={30} />
                                </View>
                                {syncing ? (
                                    <ActivityIndicator size="small" color={C.accent} />
                                ) : (
                                    <>
                                        <Ionicons name="sync-circle-outline" size={24} color={C.accent} />
                                        <View style={s.syncDot} />
                                    </>
                                )}
                            </TouchableOpacity>
                        </View>
                    )}
                </View>

                {/* Fila 2: período en una línea, avance y días al cobro (toca para ver cuándo empieza) */}
                <TouchableOpacity
                    style={s.periodRow}
                    onPress={() => setShowPeriodSheet(true)}
                    activeOpacity={0.7}
                    accessibilityRole="button"
                    accessibilityLabel={`Período ${period.label}. Toca para ver cuándo empieza`}
                >
                    <Text style={s.month} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
                        {compactPeriodLabel(period.start, period.end)}
                    </Text>
                    <Ionicons name="create-outline" size={13} color={C.primaryLight} />
                    <Text style={s.periodProgress}>· Día {period.daysPassed} de {period.daysTotal}</Text>
                    {daysLeft >= 0 && settings.paymentCycle !== "irregular" && (
                        <Text style={[s.periodProgress, { color: daysLeft <= 3 ? C.danger : C.textSub }]}>
                            · {daysLeft === 0 ? "Hoy cobras" : daysLeft === 1 ? "1 día al cobro" : `${daysLeft} días al cobro`}
                        </Text>
                    )}
                </TouchableOpacity>
            </View>

            {/* MENSAJES SIN CLASIFICAR: fila propia para que no le quite ancho al saludo */}
            {smsOn && inboxCount > 0 && (
                <View style={s.inboxRow}>
                    <TouchableOpacity
                        onPress={() => setShowInbox(true)}
                        style={s.inboxChip}
                        accessibilityRole="button"
                        accessibilityLabel={`${inboxCount} mensajes sin clasificar. Abrir buzón`}
                    >
                        <Ionicons name="file-tray-outline" size={13} color={C.warning} />
                        <Text style={s.inboxChipTxt} numberOfLines={1}>{inboxCount} sin clasificar</Text>
                    </TouchableOpacity>
                </View>
            )}

            {/* AVISO DE SINCRONIZACIÓN AUTOMÁTICA DE SMS */}
            {smsOn && autoNotice && (
                <View style={s.autoNoticeRow}>
                    <InlineNotice
                        variant={autoNotice.variant}
                        text={autoNotice.text}
                        icon="sync-circle-outline"
                        actionLabel={autoNotice.actionLabel}
                        onAction={onAutoNoticeAction}
                        style={s.autoNotice}
                    />
                    <TouchableOpacity
                        onPress={() => onDismissSmsAuto?.()}
                        style={s.autoNoticeClose}
                        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                        accessibilityRole="button"
                        accessibilityLabel="Descartar aviso"
                    >
                        <Ionicons name="close" size={18} color={C.textMuted} />
                    </TouchableOpacity>
                </View>
            )}

            {/* AVISO ÚNICO: EL PERÍODO PUEDE EMPEZAR ANTES */}
            {showPeriodNotice && (
                <View style={s.autoNoticeRow}>
                    <InlineNotice
                        variant="info"
                        text="Ahora tu período puede empezar antes si tu día de pago cae en fin de semana o feriado. Puedes cambiarlo tocando las fechas de arriba."
                        icon="calendar-outline"
                        actionLabel="Ver"
                        onAction={() => { setShowPeriodNotice(false); setShowPeriodSheet(true); }}
                        style={s.autoNotice}
                    />
                    <TouchableOpacity
                        onPress={() => setShowPeriodNotice(false)}
                        style={s.autoNoticeClose}
                        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                        accessibilityRole="button"
                        accessibilityLabel="Descartar aviso"
                    >
                        <Ionicons name="close" size={18} color={C.textMuted} />
                    </TouchableOpacity>
                </View>
            )}

            {/* GUÍA Y PRIMEROS PASOS */}
            <GettingStartedCard
                settings={settings}
                accounts={accounts}
                fixedExpenses={fixedExpenses}
                onOpenAccounts={() => onNavigateAccounts?.()}
                onOpenCardSetup={accountId => onNavigateAccounts?.({ editAccountId: accountId })}
                onOpenBudget={() => onNavigateBudget?.()}
                onOpenIncome={openForm => onNavigateIncome?.(openForm)}
                onActivateSms={() => { void handleSmsSync(); }}
                onOpenSettings={section => onNavigateSettings?.(section)}
                refreshKey={syncing}
            />

            {/* BRIEFING CFO */}
            <View ref={briefingRef} collapsable={false}>
                <BriefingCard text={briefing} loading={briefingLoading} />
            </View>

            {/* SCORE */}
            <View ref={scoreRef} collapsable={false}>
                <ScoreWidget result={scoreResult} periodLabel={period.label} onInfo={() => setShowScoreInfo(true)} />
            </View>

            {/* PATRIMONIO TOTAL */}
            <View ref={netWorthRef} collapsable={false}>
            <GlassCard radius={20} style={s.glassOuter} contentStyle={s.netWorthCard}>
                <View style={s.netWorthTitleRow}>
                    <Text style={s.netWorthTitle}>PATRIMONIO TOTAL</Text>
                    <TouchableOpacity
                        onPress={() => setShowNetWorthInfo(true)}
                        style={s.netWorthInfoBtn}
                        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    >
                        <Ionicons name="information-circle-outline" size={18} color={C.textMuted} />
                    </TouchableOpacity>
                </View>
                <Money amount={netQ} size="xl" tone="auto" align="center" containerStyle={s.moneyFill} />
                {netUSD !== 0 && (
                    <Money amount={netUSD} currency="USD" size="sm" sign="always" gradient={false} align="center"
                        style={{ color: netUSD >= 0 ? C.fx : C.danger }} containerStyle={[s.moneyFill, { marginTop: 4 }]} />
                )}
                {netEUR !== 0 && (
                    <Money amount={netEUR} currency="EUR" size="sm" sign="always" gradient={false} align="center"
                        style={{ color: netEUR >= 0 ? C.fx : C.danger }} containerStyle={[s.moneyFill, { marginTop: 4 }]} />
                )}
                {netGBP !== 0 && (
                    <Money amount={netGBP} currency="£" size="sm" sign="always" gradient={false} align="center"
                        style={{ color: netGBP >= 0 ? C.fx : C.danger }} containerStyle={[s.moneyFill, { marginTop: 4 }]} />
                )}
                {hasAccounts && (
                    <Text style={s.netWorthSource}>Solo cuentas que llevan saldo (sin tarjetas de crédito) • basado en tus cuentas</Text>
                )}
                {!hasAccounts && (
                    <Text style={s.netWorthSource}>Estimado por ingresos y gastos • ninguna cuenta lleva saldo: actívalo en Mis Cuentas</Text>
                )}
                {totalCreditCommitmentsQ > 0 && (
                    <View style={s.netWorthCommitmentsRow}>
                        <Ionicons name="card-outline" size={13} color={C.warning} />
                        <Text style={s.netWorthCommitments}>
                            {`Compromisos de crédito (aparte): ${formatMoney(totalCreditCommitmentsQ, "Q")}`}
                        </Text>
                    </View>
                )}
            </GlassCard>
            </View>

            {/* BALANCE Q */}
            <View ref={balanceQRef} collapsable={false}>
                <CurrencyCard currency="Q" income={incomeQ} expense={expenseQ} />
            </View>
            {hasUSD && <CurrencyCard currency="USD" income={incomeUSD} expense={expenseUSD} />}

            {/* COMPARATIVA CON PERÍODO ANTERIOR */}
            {periodDiff !== 0 && prevExpenseQ > 0 && (
                <View style={[s.periodBadge, { backgroundColor: periodDiff > 0 ? C.danger + "15" : C.income + "15", borderColor: periodDiff > 0 ? C.danger + "44" : C.income + "44" }]}>
                    <Ionicons name={periodDiff > 0 ? "trending-up" : "trending-down"} size={14} color={periodDiff > 0 ? C.danger : C.income} />
                    <Text style={{ color: periodDiff > 0 ? C.danger : C.income, fontSize: 12, fontWeight: "700", flex: 1, marginLeft: 8 }}>
                        {formatMoney(periodDiff, "Q", { decimals: 0, sign: "always" })} vs período anterior ({periodDiffPct.toFixed(0)}% {periodDiff > 0 ? "más" : "menos"})
                    </Text>
                    <Text style={{ color: C.textMuted, fontSize: 10 }}>{period.prevLabel}</Text>
                </View>
            )}

            {/* PRESUPUESTO */}
            <View ref={budgetRef} collapsable={false}>
                <GlassCard style={s.glassOuter} contentStyle={[s.cardContent, { alignItems: "center", paddingVertical: 24 }]}>
                    <Text style={[s.sectionTitle, { marginBottom: 4 }]}>PRESUPUESTO DEL PERÍODO</Text>
                    <Text style={{ color: C.textMuted, fontSize: 10, marginBottom: 16 }}>{period.label}</Text>
                    <BudgetRing spent={expenseQ} limit={budgetPeriod} currency="Q" />
                </GlassCard>
                <View ref={pendingTransfersRef} collapsable={false}>
                    {pending.count > 0 && (
                        <InlineNotice
                            variant="warning"
                            icon="help-circle-outline"
                            text={pendingText}
                            actionLabel="Aclarar"
                            onAction={openPendingTransfers}
                            style={s.pendingNotice}
                        />
                    )}
                </View>
            </View>

            {/* SEMÁFORO DE CAPACIDAD DE PAGO (solo con tarjetas con corte y pago) */}
            {capacity && (
                <View ref={capacityRef} collapsable={false}>
                    <CapacityChip cap={capacity} onPress={() => setShowCapacity(true)} />
                </View>
            )}

            {/* WIDGET CUENTAS */}
            <View ref={accountsRef} collapsable={false}>
                <AccountsWidget
                    accounts={accounts}
                    installments={creditInstallments}
                    settings={settings}
                    onPress={() => onNavigateAccounts?.()}
                />
            </View>

            {/* WIDGET GASTOS FIJOS */}
            <View ref={fixedRef} collapsable={false}>
                <FixedExpensesWidget fixedExpenses={fixedExpenses} settings={settings} onPress={onNavigateBudget || (() => { })} />

                {/* WIDGET METAS */}
                <GoalsWidget goals={savingsGoals} onPress={onNavigateBudget || (() => { })} />
            </View>

            {/* GRÁFICA 6 MESES */}
            <GlassCard style={s.glassOuter} contentStyle={s.cardContent}>
                <Text style={s.sectionTitle}>GASTOS Q — ÚLTIMOS 6 MESES</Text>
                <View style={{ marginTop: 16 }}>
                    <MiniBarChart data={chartData} color={C.primary} labels={months.map(m => m.label)} />
                </View>
            </GlassCard>

            {/* RECIENTES */}
            <View ref={recentRef} collapsable={false} style={{ marginBottom: 120 }}>
            <GlassCard style={s.glassOuter} contentStyle={s.cardContent}>
                <Text style={[s.sectionTitle, { marginBottom: 12 }]}>RECIENTES</Text>
                {recent.length === 0 ? (
                    <Text style={s.empty}>Sin transacciones aún.</Text>
                ) : recent.map(tx => {
                    const cat = getCat(tx.category, settings.customCategories, tx.type);
                    const txCurrency = tx.currency || "Q";
                    // Una transferencia por aclarar se ve como transferencia (no suma) con la etiqueta «por aclarar».
                    const pendingT = isPendingTransfer(tx);
                    const isTransfer = tx.type === "transfer" || pendingT;
                    return (
                        <View key={tx.id} style={s.txItem}>
                            <View style={[s.txIcon, { backgroundColor: isTransfer ? C.primary + "22" : cat.color + "22", borderColor: isTransfer ? C.primary + "44" : cat.color + "44", shadowColor: isTransfer ? C.primary : cat.color }]}>
                                <Ionicons name={isTransfer ? "swap-horizontal-outline" : cat.icon} size={20} color={isTransfer ? C.primaryLight : cat.color} />
                            </View>
                            <View style={{ flex: 1 }}>
                                <Text style={s.txDesc} numberOfLines={1}>{tx.description || cat.label}</Text>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 }}>
                                    <Text style={s.txDate}>{new Date(tx.date).toLocaleDateString("es-GT", { day: "2-digit", month: "short" })}</Text>
                                    {tx.bank && <View style={s.bankBadge}><Text style={s.bankBadgeTxt}>{tx.bank}</Text></View>}
                                    {txCurrency !== "Q" && <View style={[s.bankBadge, { backgroundColor: C.fx + "22" }]}><Text style={[s.bankBadgeTxt, { color: C.fx }]}>{txCurrency}</Text></View>}
                                    {isTransfer && !pendingT && <View style={[s.bankBadge, { backgroundColor: C.primary + "22" }]}><Text style={[s.bankBadgeTxt, { color: C.primaryLight }]}>TRANSFER</Text></View>}
                                    {pendingT && <View style={[s.bankBadge, { backgroundColor: C.warning + "22" }]}><Text style={[s.bankBadgeTxt, { color: C.warning }]}>por aclarar</Text></View>}
                                </View>
                            </View>
                            <Money
                                amount={tx.amount}
                                currency={txCurrency}
                                size="sm"
                                sign="never"
                                prefix={isTransfer ? "→ " : tx.type === "income" ? "+" : "-"}
                                tone={isTransfer ? "muted" : tx.type === "income" ? "income" : "expense"}
                                gradient={false}
                                align="right"
                                containerStyle={s.txMoney}
                            />
                        </View>
                    );
                })}
            </GlassCard>
            </View>
            </ScrollView>
            <NetWorthInfoModal visible={showNetWorthInfo} onClose={() => setShowNetWorthInfo(false)} />
            <ScoreInfoModal visible={showScoreInfo} result={scoreResult} periodLabel={period.label} onClose={() => setShowScoreInfo(false)} />
            {showCapacity && capacity && <CapacityDetailModal cap={capacity} onClose={() => setShowCapacity(false)} />}
            {dialog && <GlassDialog visible onClose={closeDialog} {...dialog} />}
            {showPeriodSheet && (
                <PeriodStartSheet
                    settings={settings}
                    onClose={() => setShowPeriodSheet(false)}
                    onChanged={() => onRefresh()}
                />
            )}
            {smsOn && (
                <SmsPendingSheet
                    visible={showPending}
                    result={pendingResult}
                    settings={settings}
                    accounts={accounts}
                    transactions={transactions}
                    fixedExpenses={fixedExpenses}
                    onClose={() => setShowPending(false)}
                    onChanged={() => { onRefresh(); StorageService.getSmsInbox().then(i => setInboxCount(i.length)).catch(() => { }); }}
                />
            )}
            <TransferQuestionsModal
                visible={showTransferQ}
                items={pendingTransferItems(transactions)}
                transactions={transactions}
                accounts={accounts}
                exchangeRate={settings.exchangeRate}
                creditInstallments={creditInstallments}
                onClose={() => setShowTransferQ(false)}
                onChanged={() => onRefresh()}
            />
            {smsOn && (
                <SmsInboxModal
                    visible={showInbox}
                    settings={settings}
                    onClose={() => setShowInbox(false)}
                    onChanged={() => { onRefresh(); StorageService.getSmsInbox().then(i => setInboxCount(i.length)); }}
                />
            )}
        </View>
    );
}

// ─────────────────────────────────────────────────────────────
// ESTILOS
// ─────────────────────────────────────────────────────────────
const s = StyleSheet.create({
    root: { flex: 1 },
    orbA: { top: -60, right: -90 },
    orbB: { top: 360, left: -120 },
    orbC: { top: 720, right: -80 },
    screen: { flex: 1, paddingHorizontal: 16 },
    header: { marginBottom: 20, gap: 8 },
    headerTop: { flexDirection: "row", alignItems: "center", gap: 10 },
    periodRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6, rowGap: 2 },
    logoBox: { width: 40, height: 40, borderRadius: 12, backgroundColor: C.primary, alignItems: "center", justifyContent: "center", borderWidth: 1, borderTopColor: C.primaryGlow, borderLeftColor: C.primaryLight, borderRightColor: C.primaryDark, borderBottomColor: C.primaryDark },
    periodProgress: { color: C.accent, fontSize: 11, fontWeight: "700" },
    pendingNotice: { marginTop: -4, marginBottom: 14 },
    periodBadge: { flexDirection: "row", alignItems: "center", borderWidth: 1, borderRadius: 12, padding: 10, marginBottom: 14, flexWrap: "wrap" },
    greeting: { color: C.text, fontSize: 22, fontWeight: "800", letterSpacing: 0.3, flex: 1, minWidth: 0 },
    month: { color: C.textPrimary, fontSize: 12, letterSpacing: 0.5, fontWeight: "700", flexShrink: 1 },
    inboxRow: { flexDirection: "row", marginTop: -8, marginBottom: 14 },
    inboxChip: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12, borderWidth: 1, borderColor: C.warning + "66", backgroundColor: C.glassFill },
    inboxChipTxt: { color: C.warning, fontSize: 11, fontWeight: "700", flexShrink: 1 },
    syncBtn: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
    syncGlass: { ...StyleSheet.absoluteFillObject, borderRadius: 20, overflow: "hidden", alignItems: "center", justifyContent: "center" },
    syncOrbOuter: { position: "absolute", width: 34, height: 34, borderRadius: 17, backgroundColor: C.primary, opacity: 0.25 },
    syncOrbInner: { position: "absolute", width: 20, height: 20, borderRadius: 10, backgroundColor: C.primaryLight, opacity: 0.35 },
    syncDot: { position: "absolute", top: -2, right: -2, width: 8, height: 8, borderRadius: 4, backgroundColor: C.accent },

    autoNoticeRow: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 14, marginTop: -6 },
    autoNotice: { flex: 1 },
    autoNoticeClose: { width: 28, height: 28, alignItems: "center", justifyContent: "center" },

    glassOuter: { marginBottom: 14 },

    briefingCard: { padding: 16 },
    briefingHeader: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 10 },
    briefingTitle: { color: C.primaryLight, fontSize: 12, fontWeight: "800", letterSpacing: 1, flex: 1 },
    briefingBadge: { backgroundColor: C.primary, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, borderWidth: 1, borderTopColor: C.primaryGlow, borderLeftColor: C.primaryLight, borderRightColor: C.primaryDark, borderBottomColor: C.primaryDark },
    briefingBadgeTxt: { color: C.onPrimary, fontSize: 10, fontWeight: "900" },
    briefingText: { color: C.text, fontSize: 13, lineHeight: 20 },
    briefingLoading: { color: C.textMuted, fontSize: 13, fontStyle: "italic" },

    scoreCard: { padding: 16 },
    scoreHeader: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 12 },
    scoreIconBg: { width: 36, height: 36, borderRadius: 10, alignItems: "center", justifyContent: "center" },
    scoreTitle: { color: C.textPrimary, fontSize: 13, fontWeight: "800", flex: 1 },
    scoreLabel: { fontSize: 11, fontWeight: "700" },
    scoreValue: { fontSize: 32, fontWeight: "900", lineHeight: 38 },
    scoreMax: { color: C.textMuted, fontSize: 14, marginLeft: 2, alignSelf: "flex-end", marginBottom: 4 },
    scoreHint: { color: C.textMuted, fontSize: 12, marginTop: 8 },
    scoreSource: { color: C.textMuted, fontSize: 10, marginTop: 6, letterSpacing: 0.5 },

    netWorthCard: { padding: 24, alignItems: "center" },
    netWorthTitleRow: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 8 },
    netWorthTitle: { color: C.textMuted, fontSize: 11, fontWeight: "900", letterSpacing: 1.5 },
    netWorthInfoBtn: { opacity: 0.7 },
    netWorthVal: { fontSize: 34, fontWeight: "900", lineHeight: 40 },
    netWorthValSub: { fontSize: 18, fontWeight: "700", marginTop: 4 },
    netWorthSource: { color: C.textMuted, fontSize: 10, marginTop: 6, letterSpacing: 0.5 },
    netWorthCommitmentsRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10 },
    netWorthCommitments: { color: C.warning, fontSize: 11, fontWeight: "700", flexShrink: 1 },

    currencyCard: { padding: 16 },
    currencyHeader: { flexDirection: "row", alignItems: "center", marginBottom: 14 },
    currencyBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, marginRight: 10 },
    currencySymbol: { fontSize: 14, fontWeight: "900" },
    currencyTitle: { color: C.textPrimary, fontSize: 13, fontWeight: "800", letterSpacing: 1 },
    currencyRow: { flexDirection: "row", alignItems: "center" },
    currencyItem: { flex: 1, alignItems: "center" },
    currencyLbl: { color: C.textMuted, fontSize: 10, fontWeight: "700", letterSpacing: 1, marginBottom: 4 },
    currencyVal: { fontSize: 15, fontWeight: "800" },
    currencyDivider: { width: 1, height: 40, backgroundColor: C.glassBorder },

    widgetCard: { padding: 16 },
    widgetHeader: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 12 },
    widgetTitle: { color: C.textPrimary, fontSize: 13, fontWeight: "800", flex: 1 },
    widgetBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8 },
    widgetBadgeTxt: { fontSize: 12, fontWeight: "800" },
    widgetItem: { flexDirection: "row", alignItems: "center", paddingVertical: 6 },
    widgetItemTxt: { flex: 1, flexShrink: 1, marginRight: 8, color: C.text, fontSize: 13, fontWeight: "600" },
    widgetItemAmt: { color: C.textPrimary, fontSize: 13, fontWeight: "800", marginRight: 8 },
    widgetItemDay: { color: C.textMuted, fontSize: 11 },
    widgetMore: { color: C.primaryLight, fontSize: 12, fontWeight: "700", marginTop: 6, textAlign: "right" },
    widgetAlert: { flexDirection: "row", alignItems: "center", gap: 6, padding: 8, borderRadius: 8, borderWidth: 1, marginTop: 8 },
    widgetAlertTxt: { fontSize: 12, fontWeight: "700" },
    overdueRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 6, marginBottom: 6 },
    overdueTxt: { color: C.danger, fontSize: 11, fontWeight: "700", flexShrink: 1 },

    accountsRow: { flexDirection: "row", alignItems: "center", marginBottom: 12 },
    accountsItem: { flex: 1, alignItems: "center" },
    accountsLbl: { color: C.textMuted, fontSize: 9, fontWeight: "700", letterSpacing: 1, marginBottom: 3 },
    accountsVal: { fontSize: 14, fontWeight: "900" },
    accountsDivider: { width: 1, height: 32, backgroundColor: C.glassBorder, marginHorizontal: 6 },
    accMiniRow: { flexDirection: "row", alignItems: "center", paddingVertical: 5, borderTopWidth: 1, borderTopColor: C.separator },
    accMiniDot: { width: 8, height: 8, borderRadius: 4, marginRight: 8 },
    accMiniName: { flex: 1, color: C.textSub, fontSize: 12 },
    accMiniVal: { fontSize: 12, fontWeight: "700" },

    cardContent: { padding: 16 },
    sectionTitle: { color: C.textPrimary, fontSize: 13, fontWeight: "800", letterSpacing: 0.8 },
    ringBg: { borderColor: C.bgDeep, alignItems: "center", justifyContent: "center" },

    txItem: { flexDirection: "row", alignItems: "center", paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.separator },
    txIcon: { width: 44, height: 44, borderRadius: 14, borderWidth: 1.5, alignItems: "center", justifyContent: "center", marginRight: 14, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.6, shadowRadius: 10, elevation: 8 },
    txDesc: { color: C.text, fontSize: 14, fontWeight: "800" },
    txDate: { color: C.textMuted, fontSize: 11 },
    txMoney: { flexShrink: 1, maxWidth: "45%" },
    moneyFill: { alignSelf: "stretch" },
    moneyRowEnd: { flexShrink: 1, maxWidth: "55%" },
    bankBadge: { backgroundColor: C.primary + "33", paddingHorizontal: 6, borderRadius: 4 },
    bankBadgeTxt: { color: C.primaryLight, fontSize: 9, fontWeight: "800" },
    empty: { color: C.textMuted, fontSize: 13, textAlign: "center", marginVertical: 10 },
});
