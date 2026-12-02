// Formateo de importes unificado. Módulo puro: sin AsyncStorage ni react-native.
// No usa Intl ni toLocaleString (Hermes no los soporta de forma consistente).

// USD se muestra como "$" (igual que el campo de equivalente en Ajustes).
export const CURRENCY_DISPLAY: Record<string, string> = { Q: "Q", USD: "$", EUR: "€", "£": "£" };

export type SignMode = "auto" | "always" | "never";

// Número absoluto con miles separados por coma y punto decimal.
export function formatNumber(n: number, decimals = 2): string {
    const [int, dec] = Math.abs(n).toFixed(decimals).split(".");
    const intFmt = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return dec !== undefined ? `${intFmt}.${dec}` : intFmt;
}

// "auto": solo '-' si es negativo; "always": '+' / '-'; "never": sin signo.
export function formatMoney(
    n: number,
    currency = "Q",
    opts: { decimals?: number; sign?: SignMode } = {}
): string {
    const decimals = opts.decimals ?? 2;
    const mode = opts.sign ?? "auto";
    const safe = isFinite(n) ? n : 0;
    const r = Number(safe.toFixed(decimals)); // evita "-0.00"
    let sign = "";
    if (mode !== "never") {
        if (r < 0) sign = "-";
        else if (mode === "always" && r > 0) sign = "+";
    }
    return `${sign}${CURRENCY_DISPLAY[currency] ?? currency} ${formatNumber(r, decimals)}`;
}

/** «1 día» / «3 días»: el sustantivo en singular solo con exactamente 1. */
export function plural(n: number, one: string, many: string): string {
    return `${n} ${n === 1 ? one : many}`;
}

/** Saludo según la hora local: antes de 12 «Buenos días», antes de 19 «Buenas tardes», después «Buenas noches». */
export function greetingFor(d: Date): string {
    const h = d.getHours();
    if (h < 12) return "Buenos días";
    if (h < 19) return "Buenas tardes";
    return "Buenas noches";
}
