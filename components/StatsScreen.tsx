import { Ionicons } from "@expo/vector-icons";
import React, { useMemo, useRef, useState } from "react";
import {
    Animated, Easing, ScrollView,
    StyleSheet, Switch, Text, TouchableOpacity, useWindowDimensions, View
} from "react-native";
import Svg, { Circle, G, Path } from "react-native-svg";
import { Account, CreditInstallment, FixedExpense, IncomeSource, Transaction, UserSettings, getCurrentFinancialPeriod, getDaysLeftInPeriod, hasPayDate } from "../services/storage";
import { isSmsFeatureOn } from "../services/features";
import { findUnpairedTransfers, movableAccounts } from "../services/TransferQuestions";
import { monthlyDebtLoad } from "../services/DebtLoad";
import { periodBudgetLimit } from "../services/PeriodBudget";
import { categoryLabelOf, getCat } from "../categories";
import {
    explainSavings, hasCurrencyActivity, isUnclassifiedTransfer, savingsComment, savingsLevel, statsRange, summarizeStats,
    topCategories, txsInRange,
} from "../services/StatsSummary";
import type { StatsCurrency, StatsPeriod, StatsSummary, StatsView } from "../services/StatsSummary";
import { C } from "../theme";
import { useTutorialAction, useTutorialRef, useTutorialScroll } from "../context/TutorialContext";
import { GlassCard } from "./GlassCard";
import { GlassSegmented } from "./GlassSegmented";
import { GlassButton } from "./GlassButton";
import { useGlassDialog } from "./GlassDialogProvider";
import { GradientText } from "./GradientText";
import { HelpButton } from "./HelpButton";
import { InlineNotice } from "./InlineNotice";
import SmsPendingSheet from "./SmsPendingSheet";
import Money from "./Money";
import { ScreenHeader } from "./ScreenHeader";
import { SignMode, formatMoney, plural } from "../services/format";

// ─────────────────────────────────────────────────────────────
// BARRA ANIMADA
// ─────────────────────────────────────────────────────────────
function AnimBar({ pct, color, height = 8 }: { pct: number; color: string; height?: number }) {
    const anim = useRef(new Animated.Value(0)).current;
    React.useEffect(() => {
        Animated.timing(anim, { toValue: Math.min(pct, 100), duration: 900, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
    }, [pct]);
    const w = anim.interpolate({ inputRange: [0, 100], outputRange: ["0%", "100%"] });
    return (
        <View style={{ height, backgroundColor: C.glassInput, borderRadius: 6, overflow: "hidden", borderWidth: 1, borderColor: C.glassBorder }}>
            <Animated.View style={{ height: "100%", width: w, backgroundColor: color, borderRadius: 6 }} />
        </View>
    );
}

// Monto compacto sin Intl: <1000 → "Q 850", ≥1000 → "Q50.2k", ≥1,000,000 → "Q1.2M" (con dólares, «$»)
function formatCompactMoney(n: number, currency: StatsCurrency = "Q"): string {
    const sym = currency === "USD" ? "$" : "Q";
    const v = Math.abs(isFinite(n) ? n : 0);
    if (Math.round(v) < 1000) return `${sym} ${Math.round(v)}`;
    const k = Math.round(v / 100) / 10; // un decimal en miles
    if (k < 1000) return `${sym}${k.toFixed(1).replace(/\.0$/, "")}k`;
    const mm = Math.round(v / 100000) / 10; // un decimal en millones
    return `${sym}${mm.toFixed(1).replace(/\.0$/, "")}M`;
}

const pc = StyleSheet.create({
    center: { position: "absolute", alignItems: "center", justifyContent: "center" },
    centerMain: { fontSize: 22, fontWeight: "900", textAlign: "center", alignSelf: "stretch", includeFontPadding: false },
    centerSub: { color: C.textSub, fontSize: 11, fontWeight: "700", letterSpacing: 0.5, textAlign: "center", alignSelf: "stretch", marginTop: 2, includeFontPadding: false },
});

// ─────────────────────────────────────────────────────────────
// GRÁFICA DE PASTEL SVG
// ─────────────────────────────────────────────────────────────
interface PieSlice { id: string; label: string; value: number; pct: number; color: string; icon: string; }

function PieChart({ slices, selected, onSelect, currency }: {
    slices: PieSlice[];
    selected: string | null;
    onSelect: (id: string | null) => void;
    currency: StatsCurrency;
}) {
    const { width } = useWindowDimensions();
    const size = width * 0.72;
    const cx = size / 2;
    const cy = size / 2;
    const radius = size * 0.38;
    const inner = size * 0.22;

    let cumAngle = -90; // Empezar desde arriba

    const polarToCartesian = (angle: number, r: number) => {
        const rad = (angle * Math.PI) / 180;
        return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
    };

    const slicePath = (startAngle: number, endAngle: number, isSelected: boolean) => {
        const r = isSelected ? radius + 8 : radius;
        const inn = isSelected ? inner - 2 : inner;
        const s = polarToCartesian(startAngle, r);
        const e = polarToCartesian(endAngle, r);
        const si = polarToCartesian(startAngle, inn);
        const ei = polarToCartesian(endAngle, inn);
        const large = endAngle - startAngle > 180 ? 1 : 0;
        return `M ${s.x} ${s.y} A ${r} ${r} 0 ${large} 1 ${e.x} ${e.y} L ${ei.x} ${ei.y} A ${inn} ${inn} 0 ${large} 0 ${si.x} ${si.y} Z`;
    };

    const total = slices.reduce((s, sl) => s + sl.value, 0);
    const selectedSlice = slices.find(s => s.id === selected);

    // Caja del texto central: cabe dentro del agujero de la dona
    const centerW = (inner - 2) * 1.5;
    const centerH = (inner - 2) * 1.2;

    return (
        <View style={{ alignItems: "center", width: size, alignSelf: "center" }}>
            <Svg width={size} height={size}>
                <G>
                    {slices.map((slice) => {
                        const angle = (slice.pct / 100) * 360;
                        const startAngle = cumAngle;
                        const endAngle = cumAngle + angle - 1;
                        cumAngle += angle;
                        const isSelected = selected === slice.id;

                        return (
                            <G key={slice.id} onPress={() => onSelect(isSelected ? null : slice.id)}>
                                <Path
                                    d={slicePath(startAngle, endAngle, isSelected)}
                                    fill={slice.color}
                                    opacity={selected && !isSelected ? 0.45 : 1}
                                />
                            </G>
                        );
                    })}
                    {/* Centro (el texto va en un View nativo superpuesto, no en SvgText) */}
                    <Circle cx={cx} cy={cy} r={inner - 2} fill={C.bg} />
                </G>
            </Svg>
            <View
                pointerEvents="none"
                style={[pc.center, { left: cx - centerW / 2, top: cy - centerH / 2, width: centerW, height: centerH }]}
            >
                {selectedSlice ? (
                    <>
                        <Text
                            style={[pc.centerMain, { color: selectedSlice.color }]}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.6}
                            maxFontSizeMultiplier={1}
                        >
                            {selectedSlice.pct.toFixed(0)}%
                        </Text>
                        <Text
                            style={pc.centerSub}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.7}
                            maxFontSizeMultiplier={1}
                        >
                            {selectedSlice.label}
                        </Text>
                    </>
                ) : (
                    <>
                        <Text
                            style={[pc.centerMain, { color: C.textPrimary }]}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.6}
                            maxFontSizeMultiplier={1}
                        >
                            {formatCompactMoney(total, currency)}
                        </Text>
                        <Text style={pc.centerSub} numberOfLines={1} maxFontSizeMultiplier={1}>TOTAL</Text>
                    </>
                )}
            </View>
        </View>
    );
}

// ─────────────────────────────────────────────────────────────
// STAT CARD
// ─────────────────────────────────────────────────────────────
function StatCard({ icon, title, value, money, subtitle, color, children, tutRef }: {
    icon: any; title: string; value: string; subtitle?: string; color: string; children?: React.ReactNode;
    money?: { amount: number; currency?: string; decimals?: 0 | 2; suffix?: string; sign?: SignMode };
    tutRef?: (n: View | null) => void;
}) {
    // Valores positivos/destacables en bronce; neutros y negativos en color plano
    const highlight = color === C.primaryLight || color === C.income;
    const valueStyle = { fontSize: value.length > 14 ? 22 : 28, fontWeight: "900" as const };
    return (
        <View ref={tutRef} collapsable={false} style={sc.wrap}>
            <GlassCard radius={16} blur={false} topAccentColor={color} topAccentWidth={3} contentStyle={sc.content}>
                <View style={sc.header}>
                    <View style={[sc.iconBg, { backgroundColor: color + "22" }]}>
                        <Ionicons name={icon} size={18} color={color} />
                    </View>
                    <Text style={sc.title}>{title}</Text>
                </View>
                {money ? (
                    <Money
                        size="lg"
                        amount={money.amount}
                        currency={money.currency}
                        decimals={money.decimals}
                        suffix={money.suffix}
                        sign={money.sign}
                        tone={color === C.danger ? "expense" : color === C.warning ? "warning" : color === C.textSub ? "muted" : "neutral"}
                        containerStyle={sc.moneyWrap}
                    />
                ) : value ? (
                    highlight ? (
                        <View style={sc.valueWrap}>
                            <GradientText text={value} style={valueStyle} />
                        </View>
                    ) : (
                        <Text style={[sc.value, valueStyle, { color }]}>{value}</Text>
                    )
                ) : null}
                {subtitle && <Text style={sc.subtitle}>{subtitle}</Text>}
                {children}
            </GlassCard>
        </View>
    );
}

const sc = StyleSheet.create({
    wrap: { marginBottom: 14 },
    content: { padding: 16 },
    header: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 10 },
    iconBg: { width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center" },
    title: { color: C.textPrimary, fontSize: 13, fontWeight: "800", letterSpacing: 0.5, flex: 1 },
    value: { marginBottom: 4 },
    valueWrap: { alignSelf: "flex-start", maxWidth: "100%", marginBottom: 4 },
    moneyWrap: { alignSelf: "stretch", marginBottom: 4 },
    subtitle: { color: C.textSub, fontSize: 12, lineHeight: 17 },
});

// ─────────────────────────────────────────────────────────────
// MINI BARRAS VERTICALES
// ─────────────────────────────────────────────────────────────
function VertBars({ data, color, labels }: { data: number[]; color: string; labels: string[] }) {
    const max = Math.max(...data, 1);
    return (
        <View style={{ flexDirection: "row", alignItems: "flex-end", height: 70, gap: 4 }}>
            {data.map((v, i) => (
                <View key={i} style={{ flex: 1, alignItems: "center" }}>
                    <View style={{ width: "80%", height: Math.max(4, (v / max) * 60), backgroundColor: color, borderRadius: 3, opacity: i === data.length - 1 ? 1 : 0.5 }} />
                    <Text style={{ color: C.textSub, fontSize: 10, marginTop: 3 }}>{labels[i]}</Text>
                </View>
            ))}
        </View>
    );
}

// ─────────────────────────────────────────────────────────────
// AHORRO EXPLICADO
// ─────────────────────────────────────────────────────────────
function SavingsExplainer({ summary, customCategories, tutRef }: {
    summary: StatsSummary;
    customCategories: UserSettings["customCategories"];
    tutRef?: (n: View | null) => void;
}) {
    const level = savingsLevel(summary);
    const rate = summary.savingsRate;
    const rateColor = level === "great" ? C.income : level === "low" ? C.warning : level === "negative" ? C.danger : C.textSub;
    const labelOf = (id: string) => categoryLabelOf(id, customCategories, "expense");
    const top = topCategories(summary.expenseByCategory, 3);
    const lines = explainSavings(summary, labelOf);
    return (
        <View ref={tutRef} collapsable={false} style={s.cardWrap}>
            <GlassCard radius={16} blur={false} contentStyle={s.cardContent}>
                <View style={s.cardHeader}>
                    <View style={[s.cardIcon, { backgroundColor: C.primary + "22" }]}>
                        <Ionicons name="wallet-outline" size={18} color={C.primaryLight} />
                    </View>
                    <Text style={s.cardTitle}>Tu ahorro explicado</Text>
                </View>

                <View style={s.sumRow}>
                    <Text style={s.sumLbl}>Ingresos</Text>
                    <Money size="md" tone="income" currency={summary.currency} decimals={0} amount={summary.income} align="right" containerStyle={s.sumMoney} />
                </View>
                <View style={s.sumRow}>
                    <Text style={s.sumLbl}>Gastos</Text>
                    <Money size="md" tone="expense" currency={summary.currency} decimals={0} amount={summary.expense} align="right" containerStyle={s.sumMoney} />
                </View>
                <View style={s.sumDivider} />
                <View style={s.sumRow}>
                    <Text style={s.sumLblStrong}>Ahorro = Ingresos − Gastos</Text>
                    <Money size="lg" tone="auto" currency={summary.currency} decimals={0} amount={summary.savings} align="right" containerStyle={s.sumMoney} />
                </View>

                {/* Tasa de ahorro */}
                <View style={[s.savingsRow, { marginTop: 16 }]}>
                    <Text style={s.savingsLbl}>Tasa de Ahorro</Text>
                    <Text style={[s.savingsVal, { color: rateColor }]}>{rate === null ? "—" : `${rate.toFixed(1)}%`}</Text>
                </View>
                <AnimBar pct={rate === null ? 0 : Math.max(0, Math.min(rate, 100))} color={rateColor} />
                <Text style={[s.savingsHint, { color: level === "great" ? C.income : C.warning }]}>{savingsComment(level)}</Text>

                {/* Lo que más pesa */}
                {top.length > 0 && (
                    <View style={{ marginTop: 16 }}>
                        <Text style={s.chartLabel}>LO QUE MÁS PESA</Text>
                        {top.map(c => {
                            const cat = getCat(c.id, customCategories, "expense");
                            return (
                                <View key={c.id} style={s.topRow}>
                                    <View style={[s.legendDot, { backgroundColor: cat.color }]} />
                                    <Text style={s.legendLabel} numberOfLines={1}>{cat.label}</Text>
                                    <Money size="sm" gradient={false} tone="muted" currency={summary.currency} decimals={0} amount={c.value} align="right" minScale={0.7} style={s.legendAmt} containerStyle={s.legendAmtWrap} />
                                    <Text style={[s.legendPct, { color: cat.color }]}>{c.pct.toFixed(0)}%</Text>
                                </View>
                            );
                        })}
                    </View>
                )}

                {/* En palabras simples */}
                <View style={{ marginTop: 16, gap: 8 }}>
                    {lines.map((l, i) => <Text key={i} style={s.explainTxt}>{l}</Text>)}
                </View>
            </GlassCard>
        </View>
    );
}

// ─────────────────────────────────────────────────────────────
// PANTALLA PRINCIPAL
// ─────────────────────────────────────────────────────────────
interface Props {
    transactions: Transaction[];
    settings: UserSettings;
    /** Visacuotas y préstamos: la deuda se mide desde ellos (no desde lo declarado en el onboarding). */
    creditInstallments?: CreditInstallment[];
    /** Fuentes de ingreso: base del ratio; sin ellas se usa el ingreso declarado. */
    incomeSources?: IncomeSource[];
    /** «Ya no la tengo»: borra la deuda declarada en el onboarding viejo. */
    onClearLegacyDebt?: () => void | Promise<void>;
    /** Cuentas (con saldos derivados): para saber si se pueden aclarar las transferencias en el Centro de revisión. */
    accounts?: Account[];
    /** Gastos fijos: el Centro de revisión los necesita para sus propuestas. */
    fixedExpenses?: FixedExpense[];
    /** Se llama cuando el Centro de revisión cambió datos (recarga la app). */
    onDataChanged?: () => void;
}

const NO_ACCOUNTS: Account[] = [];

export default function StatsScreen({
    transactions, settings, creditInstallments = [], incomeSources = [], onClearLegacyDebt,
    accounts = NO_ACCOUNTS, fixedExpenses = [], onDataChanged,
}: Props) {
    const dialog = useGlassDialog();
    const [period, setPeriod] = useState<StatsPeriod>("current");
    const [selectedSlice, setSelectedSlice] = useState<string | null>(null);
    const [legendExpanded, setLegendExpanded] = useState(false);
    const [view, setView] = useState<StatsView>("expense");
    const [currency, setCurrency] = useState<StatsCurrency>("Q");
    const [excludeTransfers, setExcludeTransfers] = useState(false);
    const [showReview, setShowReview] = useState(false);
    const smsOn = isSmsFeatureOn(settings);
    useTutorialAction("stats:setView", arg => { setView(arg === "income" || arg === "savings" ? arg : "expense"); setSelectedSlice(null); setLegendExpanded(false); });

    const headerRef = useTutorialRef('stats_header');
    const filterRef = useTutorialRef('stats_filter');
    const quickRef = useTutorialRef('stats_quick');
    const pieRef = useTutorialRef('stats_pie');
    const currencyRef = useTutorialRef('stats_currency');
    const transfersRef = useTutorialRef('stats_transfers');
    const savingsRef = useTutorialRef('stats_savings');
    const projRef = useTutorialRef('stats_projected');
    const compareRef = useTutorialRef('stats_compare');
    const accumulatedRef = useTutorialRef('stats_accumulated');
    const dailyRef = useTutorialRef('stats_daily');
    const noSpendRef = useTutorialRef('stats_nospend');
    const banksRef = useTutorialRef('stats_banks');
    const debtRef = useTutorialRef('stats_debt');
    const velocityRef = useTutorialRef('stats_velocity');
    const savingsProjRef = useTutorialRef('stats_savings_projection');
    const statsScroll = useTutorialScroll('stats');

    const now = new Date();
    const m = now.getMonth();
    const y = now.getFullYear();

    const fp = getCurrentFinancialPeriod(settings);

    // Rango del período elegido (por día local, igual que el Inicio)
    const range = statsRange(period, fp, now);
    const inRange = txsInRange(transactions, range);

    const periodLabel = period === "current" ? fp.label
        : period === "prev" ? fp.prevLabel
        : period === "year" ? `Año ${y}` : "Historial completo";

    // Moneda: el selector solo existe si el período tiene movimientos en dólares; si no, se vuelve a Q.
    const hasUSD = hasCurrencyActivity(inRange, "USD")
        || summarizeStats(inRange, { currency: "USD", excludeUnclassified: false }).unclassified.count > 0;
    const cur: StatsCurrency = hasUSD ? currency : "Q";
    const summary = summarizeStats(inRange, { currency: cur, excludeUnclassified: excludeTransfers });
    const summaryQ = summarizeStats(inRange, { currency: "Q", excludeUnclassified: excludeTransfers });

    // Transferencias de SMS sin clasificar que el Centro de revisión sí puede preguntar (sin mirar las ya descartadas:
    // esta cuenta solo decide si se muestra el botón).
    const askable = useMemo(
        () => new Set(findUnpairedTransfers(transactions, accounts, new Set(), new Date()).map(u => u.txId)),
        [transactions, accounts],
    );
    const reviewable = summary.unclassified.smsIds.filter(id => askable.has(id));
    const movable = movableAccounts(accounts).length;
    const manualN = summary.unclassified.manualIds.length;
    const smsN = summary.unclassified.smsIds.length;

    // Las tarjetas de más abajo siguen en quetzales; «Sin transferencias» también las afecta.
    const base = excludeTransfers ? transactions.filter(t => !isUnclassifiedTransfer(t)) : transactions;
    const filtered = txsInRange(base, range);

    const expensesQ = filtered.filter(t => t.type === "expense" && (t.currency === "Q" || !t.currency));
    const totalExp = summaryQ.expense;
    const totalInc = summaryQ.income;

    // ── Datos para la gráfica de pastel (gastos o ingresos) ──
    const sliceType = view === "income" ? "income" : "expense";
    const sliceSource = view === "income" ? summary.incomeByCategory : summary.expenseByCategory;
    const byCat: PieSlice[] = sliceSource.map(c => {
        const cat = getCat(c.id, settings.customCategories, sliceType);
        return { id: c.id, label: cat.label, value: c.value, pct: c.pct, color: cat.color, icon: cat.icon };
    });

    const selectedCatData = byCat.find(s => s.id === selectedSlice);

    // ── Stats ────────────────────────────────────────────────
    const daysLeft = getDaysLeftInPeriod(settings);

    // Días inclusivos entre dos fechas (ignora horas)
    const dayDiff = (a: Date, b: Date) => Math.round((new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime() - new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime()) / 86400000) + 1;

    let daysElapsed: number;
    let daysTotal: number;
    if (period === "current") {
        daysElapsed = fp.daysPassed;
        daysTotal = fp.daysTotal;
    } else if (period === "prev") {
        daysElapsed = daysTotal = dayDiff(fp.prevStart, fp.prevEnd);
    } else if (period === "year") {
        daysElapsed = dayDiff(new Date(y, 0, 1), now);
        daysTotal = dayDiff(new Date(y, 0, 1), new Date(y, 11, 31));
    } else {
        const validDates = filtered.map(t => new Date(t.date)).filter(d => !isNaN(d.getTime()));
        if (validDates.length > 0) {
            const minDate = new Date(Math.min(...validDates.map(d => d.getTime())));
            daysElapsed = daysTotal = dayDiff(minDate, now);
        } else {
            daysElapsed = daysTotal = 1;
        }
    }
    daysElapsed = Math.max(daysElapsed, 1);
    daysTotal = Math.max(daysTotal, 1);

    const dailyRate = totalExp / daysElapsed;
    const projected = dailyRate * daysTotal;
    const projIncome = period === "current" ? totalInc : (totalInc / daysElapsed) * daysTotal;
    const projBalance = projIncome - projected;

    const last6Months = Array.from({ length: 6 }, (_, i) => {
        const d = new Date(y, m - (5 - i), 1);
        return { label: d.toLocaleDateString("es-GT", { month: "short" }), month: d.getMonth(), year: d.getFullYear() };
    });

    const expByMonth = last6Months.map(mo =>
        base.filter(t => t.type === "expense" && (t.currency === "Q" || !t.currency) &&
            new Date(t.date).getMonth() === mo.month && new Date(t.date).getFullYear() === mo.year
        ).reduce((s, t) => s + t.amount, 0)
    );
    const incByMonth = last6Months.map(mo =>
        base.filter(t => t.type === "income" && (t.currency === "Q" || !t.currency) &&
            new Date(t.date).getMonth() === mo.month && new Date(t.date).getFullYear() === mo.year
        ).reduce((s, t) => s + t.amount, 0)
    );

    const netWorthByMonth = last6Months.map((_, i) => {
        const cumInc = last6Months.slice(0, i + 1).reduce((s, mo) =>
            s + base.filter(t => t.type === "income" && (t.currency === "Q" || !t.currency) &&
                new Date(t.date).getMonth() === mo.month && new Date(t.date).getFullYear() === mo.year
            ).reduce((ss, t) => ss + t.amount, 0), 0);
        const cumExp = last6Months.slice(0, i + 1).reduce((s, mo) =>
            s + base.filter(t => t.type === "expense" && (t.currency === "Q" || !t.currency) &&
                new Date(t.date).getMonth() === mo.month && new Date(t.date).getFullYear() === mo.year
            ).reduce((ss, t) => ss + t.amount, 0), 0);
        // Puede ser negativo: no se recorta a 0 (A3 del informe 2-dic).
        return cumInc - cumExp + (settings.externalSavings || 0);
    });

    const lastAccumulated = netWorthByMonth[netWorthByMonth.length - 1] ?? 0;

    const avgDaily = dailyRate;
    // Presupuesto del período (el mensual repartido según el ciclo) ÷ días del período.
    const avgDailyBudget = periodBudgetLimit(settings) / Math.max(fp.daysTotal, 1);
    const dailyPct = avgDailyBudget > 0 ? (avgDaily / avgDailyBudget) * 100 : 0;

    const daysWithExpense = new Set(expensesQ.map(t => new Date(t.date).toDateString())).size;
    const daysWithoutExpense = Math.max(daysElapsed - daysWithExpense, 0);

    const prevPeriodExp = base.filter(t => {
        const d = new Date(t.date);
        return t.type === "expense" && (t.currency === "Q" || !t.currency) &&
            d >= fp.prevStart && d <= fp.prevEnd;
    }).reduce((s, t) => s + t.amount, 0);
    const velocityDiff = totalExp - prevPeriodExp;
    const velocityPct = prevPeriodExp > 0 ? (Math.abs(velocityDiff) / prevPeriodExp) * 100 : 0;

    const avgMonthlyExp = expByMonth.reduce((s, v) => s + v, 0) / 6;
    const avgMonthlyInc = incByMonth.reduce((s, v) => s + v, 0) / 6;
    const avgMonthlySav = avgMonthlyInc - avgMonthlyExp;
    const proj6 = (settings.externalSavings || 0) + avgMonthlySav * 6;
    const proj12 = (settings.externalSavings || 0) + avgMonthlySav * 12;

    const banks = ["BAC", "BANRURAL", "GTC", "BANTRAB", "PROMERICA", "Banco"];
    const byBank = banks.map(bank => ({
        bank,
        amount: expensesQ.filter(t => t.bank === bank).reduce((s, t) => s + t.amount, 0),
        count: expensesQ.filter(t => t.bank === bank).length,
    })).filter(b => b.amount > 0).sort((a, b) => b.amount - a.amount);
    const bankMax = Math.max(...byBank.map(b => b.amount), 1);

    // Deuda = cuota mensual de visacuotas y préstamos activos (no el consumo de tarjeta). No depende del filtro de período.
    const debt = monthlyDebtLoad({ installments: creditInstallments, settings, sources: incomeSources, txs: transactions });
    const debtColor = debt.level === "high" ? C.danger : debt.level === "moderate" ? C.warning : debt.level === "healthy" ? C.income : C.textSub;
    const debtBasisTxt = debt.incomeBasis === "sources" ? "de tus fuentes" : "declarado";
    const debtLevelTxt = debt.level === "high" ? "Más del 40 % de tu ingreso se va en cuotas."
        : debt.level === "moderate" ? "Entre 20 % y 40 %: conviene no sumar cuotas nuevas."
            : "Tus cuotas están bajo control.";
    const debtSubtitle = debt.ratioPct === null
        ? "Agrega tu ingreso para ver el ratio."
        : `${formatMoney(debt.totalQ, "Q", { decimals: 0, sign: "never" })}/mes en cuotas${debt.activeCount > 0 ? ` (${debt.activeCount})` : ""} frente a tu ingreso de ${formatMoney(debt.incomeQ, "Q", { decimals: 0, sign: "never" })}/mes (${debtBasisTxt}). ${debtLevelTxt}`;
    const confirmClearLegacy = async () => {
        if (!onClearLegacyDebt) return;
        const ok = await dialog.confirm({
            title: "Quitar deuda declarada",
            message: "Se quitará de tu ratio la deuda que declaraste al configurar la app. No borra ninguna visacuota ni préstamo registrado.",
            confirmLabel: "Ya no la tengo",
            destructive: false,
            variant: "info",
        });
        if (ok) await onClearLegacyDebt();
    };

    // ── Subtítulo STAT 1 (Flujo de Caja Proyectado) ──────────
    const q0 = (n: number) => formatMoney(n, "Q", { decimals: 0, sign: "never" });
    const stat1Subtitle = period === "current"
        ? `A este ritmo (${q0(avgDaily)}/día), proyectas gastar ${q0(projected)} este período. ${projBalance >= 0 ? `Te sobraría ${q0(projBalance)}.` : `Te faltarían ${q0(projBalance)}.`} ${hasPayDate(settings) ? `Días hasta próximo ingreso: ${daysLeft}.` : `Días que le quedan al período: ${daysLeft}.`}`
        : period === "year"
            ? `A este ritmo (${q0(avgDaily)}/día), proyectas gastar ${q0(projected)} este año. ${projBalance >= 0 ? `Te sobraría ${q0(projBalance)}.` : `Te faltarían ${q0(projBalance)}.`}`
            : `Gastaste ${q0(projected)} en ${periodLabel} (${q0(avgDaily)}/día). ${projBalance >= 0 ? `Te sobró ${q0(projBalance)}.` : `Te faltaron ${q0(projBalance)}.`}`;

    return (
        <ScrollView
            ref={statsScroll.ref}
            onScroll={statsScroll.onScroll}
            scrollEventThrottle={statsScroll.scrollEventThrottle}
            style={s.screen}
            showsVerticalScrollIndicator={false}
        >

            {/* TÍTULO */}
            <ScreenHeader
                title="Estadísticas"
                subtitle="Análisis completo de tu economía"
                right={<HelpButton tutorialId="tutorial_stats" />}
                headerRef={headerRef}
            />

            {/* FILTRO PERÍODO */}
            <GlassSegmented
                containerRef={filterRef}
                value={period}
                onChange={(v) => { setPeriod(v); setSelectedSlice(null); setLegendExpanded(false); }}
                options={[
                    { value: "current", label: "Per. Actual" },
                    { value: "prev", label: "Per. Anterior" },
                    { value: "year", label: "Este Año" },
                    { value: "all", label: "Todo" },
                ]}
                style={{ marginBottom: 14 }}
            />

            {/* ETIQUETA PERÍODO ACTIVO */}
            <View style={s.periodRow}>
                <Ionicons name="calendar-outline" size={14} color={C.textSub} />
                <Text style={s.periodTxt} numberOfLines={1}>{periodLabel}</Text>
            </View>

            {/* SELECTOR DE MONEDA (solo si el período tiene dólares) */}
            {hasUSD && (
                <View style={{ marginBottom: 14 }}>
                    <GlassSegmented
                        containerRef={currencyRef}
                        value={cur}
                        onChange={(v) => { setCurrency(v); setSelectedSlice(null); setLegendExpanded(false); }}
                        options={[
                            { value: "Q", label: "Quetzales (Q)" },
                            { value: "USD", label: "Dólares ($)" },
                        ]}
                    />
                    {cur === "USD" && <Text style={s.quickHint}>Las tarjetas de más abajo siguen en quetzales.</Text>}
                </View>
            )}

            {/* RESUMEN RÁPIDO: cada cuadro cambia la gráfica de abajo */}
            <View ref={quickRef} collapsable={false}>
                <View style={s.quickRow}>
                    {([
                        { v: "income" as StatsView, lbl: "INGRESOS", a11y: "Ver ingresos", accent: C.income },
                        { v: "expense" as StatsView, lbl: "GASTOS", a11y: "Ver gastos", accent: C.expense },
                        { v: "savings" as StatsView, lbl: "AHORRO", a11y: "Ver ahorro", accent: summary.savings >= 0 ? C.accent : C.danger },
                    ]).map(q => {
                        const selected = view === q.v;
                        return (
                            <TouchableOpacity
                                key={q.v}
                                style={s.quickTouch}
                                activeOpacity={0.85}
                                onPress={() => { setView(q.v); setSelectedSlice(null); setLegendExpanded(false); }}
                                accessibilityRole="button"
                                accessibilityState={{ selected }}
                                accessibilityLabel={q.a11y}
                            >
                                <GlassCard
                                    radius={14}
                                    blur={false}
                                    topAccentColor={q.accent}
                                    topAccentWidth={selected ? 4 : 2}
                                    style={selected ? [s.quickCard, s.quickCardActive] : s.quickCard}
                                    contentStyle={s.quickContent}
                                >
                                    <Text style={s.quickLbl}>{q.lbl}</Text>
                                    {q.v === "income" && <Money size="md" tone="income" sign="always" currency={cur} decimals={0} amount={summary.income} align="center" containerStyle={s.quickMoney} />}
                                    {q.v === "expense" && <Money size="md" tone="expense" sign="always" currency={cur} decimals={0} amount={-summary.expense} align="center" containerStyle={s.quickMoney} />}
                                    {q.v === "savings" && <Money size="md" tone="auto" sign="always" currency={cur} decimals={0} amount={summary.savings} align="center" containerStyle={s.quickMoney} />}
                                </GlassCard>
                            </TouchableOpacity>
                        );
                    })}
                </View>
                <Text style={s.quickHint}>Toca un cuadro para cambiar la gráfica.</Text>
            </View>

            {/* AVISO DE TRANSFERENCIAS SIN CLASIFICAR */}
            {(summary.unclassified.count > 0 || excludeTransfers) && (
                <View ref={transfersRef} collapsable={false} style={s.cardWrap}>
                    <GlassCard radius={16} blur={false} contentStyle={s.cardContent}>
                        {summary.unclassified.count > 0 && (
                            <InlineNotice
                                variant="warning"
                                text={`${formatMoney(summary.unclassified.total, cur)} en transferencias sin clasificar: puede que sea dinero entre tus cuentas.${excludeTransfers ? " No se cuentan en esta pantalla." : " Por ahora se cuentan como gasto o ingreso."}`}
                            />
                        )}
                        {manualN > 0 && (
                            <Text style={s.transferNote}>
                                {manualN === 1 ? "1 la registraste" : `${manualN} las registraste`} a mano: si fue dinero entre tus cuentas, cambia su categoría en Movimientos o regístralo con «Transferir» en Cuentas.
                            </Text>
                        )}
                        {smsN > 0 && !smsOn && (
                            <Text style={s.transferNote}>Activa los SMS en Ajustes para aclararlas en el Centro de revisión.</Text>
                        )}
                        {smsN > 0 && smsOn && movable < 2 && (
                            <Text style={s.transferNote}>Para aclararlas necesitas al menos dos cuentas que no sean tarjeta.</Text>
                        )}
                        {smsN > 0 && smsOn && movable >= 2 && reviewable.length === 0 && (
                            <Text style={s.transferNote}>Ya respondiste estas preguntas antes («A otra persona» o «Ingreso externo»); si fue dinero entre tus cuentas, cambia su categoría en Movimientos.</Text>
                        )}
                        {smsOn && reviewable.length > 0 && movable >= 2 && (
                            <GlassButton
                                kind="secondary"
                                icon="shield-checkmark-outline"
                                label="Aclarar en el Centro de revisión"
                                onPress={() => setShowReview(true)}
                                style={s.reviewBtn}
                            />
                        )}
                        <View style={s.switchRow}>
                            <View style={s.switchText}>
                                <Text style={s.switchLabel}>Sin transferencias</Text>
                                <Text style={s.switchHint}>Quita estos movimientos de los totales y gráficas de esta pantalla. No borra nada.</Text>
                            </View>
                            <Switch
                                value={excludeTransfers}
                                onValueChange={v => { setExcludeTransfers(v); setSelectedSlice(null); }}
                                trackColor={{ false: C.bgDeep, true: C.accent }}
                                thumbColor={C.text}
                                accessibilityLabel="Sin transferencias"
                            />
                        </View>
                    </GlassCard>
                </View>
            )}

            {/* ── ÁREA DE LA GRÁFICA: ingresos, gastos o ahorro ── */}
            {view === "savings" ? (
                <SavingsExplainer summary={summary} customCategories={settings.customCategories} tutRef={savingsRef} />
            ) : (
                <View ref={pieRef} collapsable={false} style={s.cardWrap}>
                    <GlassCard radius={16} blur={false} contentStyle={s.cardContent}>
                        <View style={s.cardHeader}>
                            <View style={[s.cardIcon, { backgroundColor: C.primary + "22" }]}>
                                <Ionicons name="pie-chart-outline" size={18} color={C.primaryLight} />
                            </View>
                            <Text style={s.cardTitle}>
                                {view === "income" ? "Ingresos" : "Gastos"} por categoría — {periodLabel}
                            </Text>
                        </View>

                        {byCat.length === 0 ? (
                            <Text style={s.emptyChart}>
                                No hay {view === "income" ? "ingresos" : "gastos"} en {cur === "USD" ? "dólares" : "quetzales"} en este período.
                            </Text>
                        ) : (
                            <>
                                <PieChart slices={byCat} selected={selectedSlice} onSelect={setSelectedSlice} currency={cur} />

                                {/* Detalle de slice seleccionado */}
                                {selectedCatData && (
                                    <View style={[s.sliceDetail, { borderColor: selectedCatData.color + "55", backgroundColor: selectedCatData.color + "11" }]}>
                                        <Ionicons name={selectedCatData.icon as any} size={20} color={selectedCatData.color} />
                                        <View style={{ flex: 1, marginLeft: 10 }}>
                                            <Text style={[s.sliceName, { color: selectedCatData.color }]}>{selectedCatData.label}</Text>
                                            <Money size="md" tone="neutral" currency={cur} amount={selectedCatData.value} containerStyle={s.sliceAmt} />
                                        </View>
                                        <Text style={[s.slicePct, { color: selectedCatData.color }]}>{selectedCatData.pct.toFixed(1)}%</Text>
                                    </View>
                                )}

                                {/* Leyenda */}
                                <View style={{ marginTop: 16 }}>
                                    {(legendExpanded ? byCat : byCat.slice(0, 3)).map(cat => (
                                        <TouchableOpacity
                                            key={cat.id}
                                            style={[s.legendRow, selectedSlice === cat.id && { backgroundColor: cat.color + "11", borderRadius: 8 }]}
                                            onPress={() => setSelectedSlice(selectedSlice === cat.id ? null : cat.id)}
                                        >
                                            <View style={s.legendTop}>
                                                <View style={[s.legendDot, { backgroundColor: cat.color }]} />
                                                <Ionicons name={cat.icon as any} size={14} color={cat.color} style={{ marginRight: 6 }} />
                                                <Text style={s.legendLabel} numberOfLines={1}>{cat.label}</Text>
                                                <Money size="sm" gradient={false} tone="muted" currency={cur} decimals={0} amount={cat.value} align="right" minScale={0.7} style={s.legendAmt} containerStyle={s.legendAmtWrap} />
                                                <Text style={[s.legendPct, { color: cat.color }]}>{cat.pct.toFixed(0)}%</Text>
                                            </View>
                                            <View style={s.legendBar}>
                                                <AnimBar pct={cat.pct} color={cat.color} height={5} />
                                            </View>
                                        </TouchableOpacity>
                                    ))}
                                    {byCat.length > 3 && (
                                        <GlassButton
                                            kind="secondary"
                                            label={legendExpanded ? "Ver menos" : `Ver todas (${byCat.length})`}
                                            icon={legendExpanded ? "chevron-up" : "chevron-down"}
                                            onPress={() => setLegendExpanded(v => !v)}
                                            style={s.legendToggle}
                                        />
                                    )}
                                </View>
                            </>
                        )}
                    </GlassCard>
                </View>
            )}

            {/* STAT 1 — Flujo proyectado */}
            <StatCard tutRef={projRef} icon="trending-up-outline" title="Flujo de Caja Proyectado" value="" money={{ amount: projected }} color={projBalance >= 0 ? C.income : C.danger}
                subtitle={stat1Subtitle}
            />

            {/* STAT 2 — Comparativa mes a mes */}
            <StatCard tutRef={compareRef} icon="bar-chart-outline" title="Comparativa Últimos 6 Meses" value="" color={C.primary}>
                <Text style={s.chartLabel}>GASTOS</Text>
                <VertBars data={expByMonth} color={C.expense} labels={last6Months.map(m => m.label)} />
                <View style={{ height: 28 }} />
                <Text style={s.chartLabel}>INGRESOS</Text>
                <VertBars data={incByMonth} color={C.income} labels={last6Months.map(m => m.label)} />
                {period === "current" && velocityDiff !== 0 && (
                    <View style={[s.trendBadge, { backgroundColor: velocityDiff > 0 ? C.danger + "22" : C.income + "22", marginTop: 12 }]}>
                        <Ionicons name={velocityDiff > 0 ? "trending-up" : "trending-down"} size={14} color={velocityDiff > 0 ? C.danger : C.income} />
                        <Text style={{ flexShrink: 1, color: velocityDiff > 0 ? C.danger : C.income, fontSize: 12, fontWeight: "700", marginLeft: 6 }}>
                            {formatMoney(velocityDiff, "Q", { decimals: 0, sign: "always" })} vs período anterior ({velocityPct.toFixed(0)}%)
                        </Text>
                    </View>
                )}
            </StatCard>

            {/* STAT 3 — Ahorro acumulado (flujo de transacciones, no saldo de cuentas) */}
            <StatCard tutRef={accumulatedRef} icon="diamond-outline" title="Ahorro Acumulado" value="" money={{ amount: lastAccumulated, decimals: 0 }} color={lastAccumulated >= 0 ? C.primaryLight : C.danger}
                subtitle="Ingresos menos gastos registrados en Q, acumulado en los últimos 6 meses. No es el saldo de tus cuentas (eso lo ves en Cuentas y en el Dashboard) — es tu tendencia de ahorro según lo que fuiste registrando. Puede ser negativo: ingresos menos gastos registrados, más tus ahorros externos."
            >
                <View style={{ marginTop: 12 }}>
                    <VertBars data={netWorthByMonth} color={C.primaryLight} labels={last6Months.map(m => m.label)} />
                </View>
            </StatCard>

            {/* STAT 4 — Gasto promedio diario */}
            <StatCard tutRef={dailyRef} icon="today-outline" title="Gasto Promedio Diario" value="" money={{ amount: avgDaily, suffix: "/día" }} color={dailyPct > 100 ? C.danger : dailyPct > 80 ? C.warning : C.accent}
                subtitle={`Tu presupuesto diario ideal es ${formatMoney(avgDailyBudget, "Q", { decimals: 2, sign: "never" })}/día y gastas en promedio ${formatMoney(avgDaily, "Q", { decimals: 2, sign: "never" })}/día: vas al ${Math.round(dailyPct)} % de ese ritmo.${period === "current" && periodBudgetLimit(settings) > 0 ? ` En total llevas el ${Math.round((totalExp / periodBudgetLimit(settings)) * 100)} % del presupuesto del período.` : ""}`}
            >
                <AnimBar pct={dailyPct} color={dailyPct > 100 ? C.danger : dailyPct > 80 ? C.warning : C.accent} />
            </StatCard>

            {/* STAT 5 — Días sin gastar */}
            <StatCard tutRef={noSpendRef} icon="shield-checkmark-outline" title="Días Sin Gastar" value={`${daysWithoutExpense} días`} color={daysWithoutExpense >= 3 ? C.income : C.textSub}
                subtitle={period === "current"
                    ? `Van ${plural(daysElapsed, "día", "días")} de los ${fp.daysTotal} del período; gastaste en ${plural(daysWithExpense, "día", "días")}.`
                    : `De ${plural(daysElapsed, "día", "días")}, gastaste en ${plural(daysWithExpense, "día", "días")}.`}
            />

            {/* STAT 6 — Desglose por banco */}
            {byBank.length > 0 && (
                <StatCard tutRef={banksRef} icon="business-outline" title="Gasto por Banco / Tarjeta" value="" color={C.fx}>
                    {byBank.map(b => (
                        <View key={b.bank} style={s.bankRow}>
                            <View style={s.bankInfo}>
                                <Text style={s.bankName} numberOfLines={1}>{b.bank}</Text>
                                <Text style={s.bankCount} numberOfLines={1}>{b.count} transacciones</Text>
                            </View>
                            <View style={{ flex: 1, marginHorizontal: 12 }}>
                                <AnimBar pct={(b.amount / bankMax) * 100} color={C.fx} height={6} />
                            </View>
                            <Money size="sm" gradient={false} tone="neutral" decimals={0} amount={b.amount} align="right" minScale={0.7} style={s.bankAmount} containerStyle={s.bankAmountWrap} />
                        </View>
                    ))}
                </StatCard>
            )}

            {/* STAT 7 — Ratio deuda/ingreso (cuotas mensuales reales) */}
            {debt.totalQ > 0 && (
                <StatCard tutRef={debtRef} icon="alert-circle-outline" title="Ratio Deuda / Ingreso (cuotas mensuales)" color={debtColor}
                    value={debt.ratioPct !== null ? `${debt.ratioPct.toFixed(1)}%` : ""}
                    money={debt.ratioPct === null ? { amount: debt.totalQ, decimals: 0, suffix: "/mes", sign: "never" } : undefined}
                    subtitle={debtSubtitle}
                >
                    {debt.ratioPct !== null && <AnimBar pct={Math.min(debt.ratioPct, 100)} color={debtColor} />}
                    {debt.legacyQ > 0 && (
                        <>
                            <InlineNotice
                                variant="info"
                                style={{ marginTop: 12 }}
                                text={`Incluye ${formatMoney(debt.legacyQ, "Q", { decimals: 0, sign: "never" })} que declaraste al configurar la app; no se actualiza solo. Regístralo como préstamo en Cuentas → Visacuotas.`}
                            />
                            {!!onClearLegacyDebt && (
                                <GlassButton kind="ghost" label="Ya no la tengo" onPress={confirmClearLegacy} style={{ marginTop: 8 }} />
                            )}
                        </>
                    )}
                </StatCard>
            )}

            {/* STAT 8 — Velocidad de gasto */}
            {period === "current" && (
                <StatCard tutRef={velocityRef} icon="speedometer-outline" title="Velocidad de Gasto" value={velocityDiff === 0 ? "Sin cambio" : ""}
                    money={velocityDiff !== 0 ? { amount: velocityDiff, sign: "always", decimals: 0 } : undefined}
                    color={velocityDiff > 0 ? C.danger : velocityDiff < 0 ? C.income : C.textSub}
                    subtitle={velocityDiff > 0 ? `Gastas ${q0(velocityDiff)} más que el período anterior (${velocityPct.toFixed(0)}% más rápido).` : velocityDiff < 0 ? `Gastas ${q0(velocityDiff)} menos que el período anterior. ¡Buen trabajo!` : "Sin datos para comparar."}
                />
            )}

            {/* STAT 9 — Proyección de ahorro (misma métrica de flujo que la tarjeta de arriba) */}
            <StatCard tutRef={savingsProjRef} icon="rocket-outline" title="Proyección de Ahorro" value="" money={{ amount: Math.max(proj6, 0), decimals: 0, suffix: " en 6 meses" }} color={avgMonthlySav >= 0 ? C.primaryLight : C.danger}
                subtitle={`A tu ritmo actual de ahorro (${formatMoney(avgMonthlySav, "Q", { decimals: 0 })}/mes), tu ahorro acumulado en 12 meses sería ${q0(Math.max(proj12, 0))}.${avgMonthlySav < 0 ? " Atención: estás en negativo." : ""} (Basado en transacciones registradas, no en el saldo de tus cuentas.)`}
            />

            <View style={{ height: 120 }} />

            {smsOn && (
                <SmsPendingSheet
                    visible={showReview}
                    result={null}
                    settings={settings}
                    accounts={accounts}
                    transactions={transactions}
                    fixedExpenses={fixedExpenses}
                    onClose={() => setShowReview(false)}
                    onChanged={() => { onDataChanged?.(); }}
                />
            )}
        </ScrollView>
    );
}

// ─────────────────────────────────────────────────────────────
// ESTILOS
// ─────────────────────────────────────────────────────────────
const s = StyleSheet.create({
    screen: { flex: 1, paddingHorizontal: 16 },
    periodRow: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 14, paddingHorizontal: 4 },
    periodTxt: { color: C.textSub, fontSize: 11, fontWeight: "700", flexShrink: 1 },
    quickRow: { flexDirection: "row", gap: 10, marginBottom: 14 },
    quickTouch: { flex: 1 },
    quickCard: { flex: 1 },
    quickCardActive: { borderWidth: 1.5, borderColor: C.glassActiveBorder, borderRadius: 14 },
    quickHint: { color: C.textSub, fontSize: 11, marginTop: 8, marginBottom: 2, paddingHorizontal: 4 },
    emptyChart: { color: C.textSub, fontSize: 13, lineHeight: 19 },
    transferNote: { color: C.textSub, fontSize: 12, lineHeight: 17, marginTop: 10 },
    reviewBtn: { marginTop: 12 },
    switchRow: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 12 },
    switchText: { flex: 1 },
    switchLabel: { color: C.textPrimary, fontSize: 14, fontWeight: "700" },
    switchHint: { color: C.textSub, fontSize: 12, marginTop: 2, lineHeight: 17 },
    sumRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 8 },
    sumLbl: { color: C.textSub, fontSize: 13, fontWeight: "700" },
    sumLblStrong: { color: C.textPrimary, fontSize: 13, fontWeight: "800", flex: 1 },
    sumMoney: { flexShrink: 1 },
    sumDivider: { height: 1, backgroundColor: C.glassBorder, marginVertical: 6 },
    topRow: { flexDirection: "row", alignItems: "center", paddingVertical: 6 },
    explainTxt: { color: C.textSub, fontSize: 13, lineHeight: 19 },
    quickContent: { padding: 12, alignItems: "center" },
    quickLbl: { color: C.textSub, fontSize: 10, fontWeight: "700", letterSpacing: 1, marginBottom: 4 },
    quickMoney: { alignSelf: "stretch" },
    cardWrap: { marginBottom: 14 },
    cardContent: { padding: 16 },
    cardHeader: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 14 },
    cardIcon: { width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center" },
    cardTitle: { color: C.textPrimary, fontSize: 13, fontWeight: "800", letterSpacing: 0.5, flex: 1 },
    sliceDetail: { flexDirection: "row", alignItems: "center", padding: 12, borderRadius: 12, borderWidth: 1, marginTop: 12 },
    sliceName: { fontSize: 14, fontWeight: "800" },
    sliceAmt: { marginTop: 2 },
    slicePct: { fontSize: 22, fontWeight: "900" },
    legendRow: { paddingVertical: 8, paddingHorizontal: 6 },
    legendTop: { flexDirection: "row", alignItems: "center" },
    legendBar: { marginTop: 6, marginLeft: 24 },
    legendToggle: { minHeight: 42, paddingVertical: 8, marginTop: 8 },
    legendDot: { width: 10, height: 10, borderRadius: 5, marginRight: 8 },
    legendLabel: { color: C.text, fontSize: 13, fontWeight: "600", flex: 1, minWidth: 0, marginRight: 8 },
    legendAmt: { color: C.textSub, fontSize: 11, fontWeight: "700" },
    legendAmtWrap: { minWidth: 62 },
    legendPct: { fontSize: 11, fontWeight: "900", minWidth: 35, textAlign: "right" },
    savingsRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 6 },
    savingsLbl: { color: C.textSub, fontSize: 12, fontWeight: "600" },
    savingsVal: { fontSize: 18, fontWeight: "900" },
    savingsHint: { fontSize: 11, marginTop: 6 },
    chartLabel: { color: C.textSub, fontSize: 10, fontWeight: "700", letterSpacing: 1, marginBottom: 8 },
    trendBadge: { flexDirection: "row", alignItems: "center", padding: 10, borderRadius: 10 },
    bankRow: { flexDirection: "row", alignItems: "center", marginBottom: 12 },
    bankInfo: { flexShrink: 1, maxWidth: "35%" },
    bankName: { color: C.text, fontSize: 12, fontWeight: "700" },
    bankCount: { color: C.textSub, fontSize: 10 },
    bankAmount: { color: C.textPrimary, fontSize: 13, fontWeight: "800" },
    bankAmountWrap: { minWidth: 64 },
});
