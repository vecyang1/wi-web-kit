import { type ReactNode } from "react";
export interface DiagnosticsModelRow {
    label: string;
    kind: string;
    model: string;
    reasoningEffort?: string;
}
export interface DiagnosticsConfigField {
    key: string;
    label: string;
    type?: "text" | "number" | "boolean" | "select";
    min?: number;
    max?: number;
    step?: number;
    options?: Array<{
        value: string;
        label: string;
    }>;
}
export interface DiagnosticsProbeEntry {
    kind: string;
    model: string;
    ok: boolean;
    latencyMs?: number;
    error?: string;
}
export interface DiagnosticsProbeSummary {
    healthOk: boolean;
    version?: string;
    healthLatencyMs: number;
    probes: DiagnosticsProbeEntry[];
}
export interface DiagnosticsSheetProps {
    open: boolean;
    onClose: () => void;
    apiBaseUrl: string;
    theme?: "light" | "dark";
    title?: string;
    models?: DiagnosticsModelRow[];
    configFields?: DiagnosticsConfigField[];
    adminToken?: string;
    onAdminTokenChange?: (token: string) => void;
    onProbeComplete?: (summary: DiagnosticsProbeSummary) => void;
    onConfigSaved?: (verifiedConfig: Record<string, unknown>) => void;
    onTrackAction?: (action: string, attrs?: Record<string, string | number | boolean>) => void;
    fetchImpl?: typeof fetch;
    children?: ReactNode;
}
export declare function DiagnosticsSheet({ open, onClose, apiBaseUrl, theme, title, models, configFields, adminToken, onAdminTokenChange, onProbeComplete, onConfigSaved, onTrackAction, fetchImpl, children, }: DiagnosticsSheetProps): import("react").JSX.Element | null;
