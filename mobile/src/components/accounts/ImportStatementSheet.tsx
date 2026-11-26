// ImportStatementSheet — mobile bank-statement import.
//
// Mirrors the web flow: pick an account + file → preview (parse, reconcile,
// dedup) → review/edit categories → commit (bulk insert + balance reconcile).
// The server does all the heavy lifting; this is the picker + review UI.

import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  Text,
  View,
} from "react-native";
import * as DocumentPicker from "expo-document-picker";
import {
  AlertTriangle,
  Check,
  FileSpreadsheet,
  ShieldCheck,
  Upload,
} from "lucide-react-native";
import { useQueryClient } from "@tanstack/react-query";

import { Tokens } from "@/lib/design";
import { formatCurrency } from "@/lib/format";
import { hapticMedium } from "@/lib/haptics";
import { useColorScheme } from "@/hooks/useAppColorScheme";
import { useAccounts, type AccountDoc } from "@/hooks/useAccounts";
import {
  previewStatement,
  commitStatement,
  type ImportPreview,
  type ImportPreviewRow,
  type PickedFile,
} from "@/hooks/useImportStatement";
import { categoryNames } from "@/_shared/validations/transaction";
import { getCategoryPalette } from "@/_shared/categories";

import { BottomSheet } from "@/components/ui/BottomSheet";
import { SheetHeader } from "@/components/transactions/SheetHeader";

interface Props {
  visible: boolean;
  onClose: () => void;
}

const IMPORTABLE_TYPES: AccountDoc["type"][] = ["bank", "cash", "credit", "other"];
const ACCEPT_EXT = /\.(xls|xlsx|csv)$/i;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // mirror the server's 5 MB cap
const MAX_PREVIEW_ROWS = 50; // cap rendered rows; all rows still get committed

export function ImportStatementSheet({ visible, onClose }: Props) {
  const dark = useColorScheme() === "dark";
  const queryClient = useQueryClient();
  const { data: accountsRaw = [] } = useAccounts({ includeGoals: false });

  const accounts = useMemo(
    () =>
      accountsRaw.filter(
        (a) => !a.isSystem && !a.isDeleted && IMPORTABLE_TYPES.includes(a.type),
      ),
    [accountsRaw],
  );

  const [accountId, setAccountId] = useState("");
  const [file, setFile] = useState<PickedFile | null>(null);
  const [step, setStep] = useState<"select" | "preview" | "done">("select");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [rows, setRows] = useState<ImportPreviewRow[]>([]);
  const [result, setResult] = useState<{
    inserted: number;
    skipped: number;
    balance: number | null;
  } | null>(null);
  // null = closed, a number = editing that row's category, "bulk" = set-all-Other
  const [pickerTarget, setPickerTarget] = useState<number | "bulk" | null>(null);

  const reset = () => {
    setAccountId("");
    setFile(null);
    setStep("select");
    setBusy(false);
    setPreview(null);
    setRows([]);
    setResult(null);
    setPickerTarget(null);
  };

  const close = () => {
    reset();
    onClose();
  };
  // Don't let a backdrop/X dismiss mid-upload (the request would be orphaned).
  const requestClose = () => {
    if (!busy) close();
  };

  const setRowCategory = (i: number, category: string) =>
    setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, category } : r)));
  const setAllOther = (category: string) =>
    setRows((prev) =>
      prev.map((r) =>
        r.category === "Other" && !r.isDuplicate ? { ...r, category } : r,
      ),
    );

  const pickFile = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: "*/*",
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (res.canceled || !res.assets?.[0]) return;
      const asset = res.assets[0];
      if (!ACCEPT_EXT.test(asset.name)) {
        Alert.alert(
          "Unsupported file",
          "Choose a .xls, .xlsx or .csv statement exported from your bank.",
        );
        return;
      }
      if (asset.size && asset.size > MAX_UPLOAD_BYTES) {
        Alert.alert("File too large", "Choose a statement smaller than 5 MB.");
        return;
      }
      setFile({ uri: asset.uri, name: asset.name, mimeType: asset.mimeType });
    } catch {
      Alert.alert("Couldn't open file picker", "Please try again.");
    }
  };

  const runPreview = async (mapping?: unknown) => {
    if (!accountId) return Alert.alert("Pick an account to import into");
    if (!file) return Alert.alert("Choose a statement file first");
    setBusy(true);
    try {
      const data = await previewStatement({ file, accountId, mapping });
      if (data.needsMapping) {
        if (data.suggestedMapping && !mapping) {
          await runPreview(data.suggestedMapping);
          return;
        }
        Alert.alert(
          "Unsupported format",
          data.message ||
            "We couldn't recognize this bank's layout. Try exporting as CSV.",
        );
        return;
      }
      setPreview(data);
      setRows(data.rows ?? []);
      setPickerTarget(null); // clear any category picker left open from a prior preview
      setStep("preview");
    } catch (err) {
      Alert.alert(
        "Couldn't read the statement",
        (err as Error).message ?? "Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  const runCommit = async () => {
    if (rows.length === 0) return;
    hapticMedium();
    setBusy(true);
    try {
      const data = await commitStatement({
        accountId,
        // Send all rows (the server dedups); duplicates included so a re-import
        // can still reconcile the balance.
        rows: rows.map((r) => ({
          date: r.date,
          description: r.description,
          amount: r.amount,
          type: r.type,
          category: r.category,
          balance: r.balance,
        })),
        openingBalance: preview?.stats?.openingBalance ?? null,
        closingBalance: preview?.stats?.closingBalance ?? null,
      });
      setResult({
        inserted: data.inserted ?? 0,
        skipped: data.skipped ?? 0,
        balance: typeof data.balance === "number" ? data.balance : null,
      });
      setStep("done");
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["transactions-infinite"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["reports"] });
    } catch (err) {
      Alert.alert("Import failed", (err as Error).message ?? "Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const stats = preview?.stats;
  const rec = preview?.reconcile;
  const otherCount = rows.filter((r) => !r.isDuplicate && r.category === "Other").length;
  const newCount = stats?.newCount ?? 0;

  return (
    <BottomSheet visible={visible} onClose={requestClose}>
      <SheetHeader title="Import statement" onClose={requestClose} />

      {/* ── Step 1: select account + file ─────────────────────────────── */}
      {step === "select" && (
        <View>
          <Label dark={dark}>Import into</Label>
          {accounts.length === 0 ? (
            <Text style={{ color: Tokens.amber, fontSize: 12.5, marginBottom: 14 }}>
              Add a bank, cash or card account first.
            </Text>
          ) : (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 18 }}>
              {accounts.map((a) => {
                const active = a._id === accountId;
                return (
                  <Pressable
                    key={a._id}
                    onPress={() => setAccountId(a._id)}
                    android_ripple={{ color: "rgba(0,0,0,0.06)" }}
                    style={{
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                      borderRadius: 12,
                      borderWidth: 1.5,
                      borderColor: active ? Tokens.brand : dark ? Tokens.borderDark : Tokens.border,
                      backgroundColor: active
                        ? dark ? "#1e3a8a40" : Tokens.brandSoft
                        : dark ? Tokens.cardSoftDark : Tokens.card,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 13,
                        fontWeight: active ? "700" : "600",
                        color: active ? Tokens.brand : dark ? Tokens.textDarkPrimary : Tokens.text,
                      }}
                    >
                      {a.name}
                      {a.accountNumberLast4 ? `  •••• ${a.accountNumberLast4}` : ""}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          <Label dark={dark}>Statement file</Label>
          <Pressable
            onPress={pickFile}
            android_ripple={{ color: "rgba(0,0,0,0.06)" }}
            style={{
              borderWidth: 2,
              borderStyle: "dashed",
              borderColor: file ? Tokens.brand : dark ? Tokens.borderDark : Tokens.borderStrong,
              borderRadius: 16,
              paddingVertical: 26,
              alignItems: "center",
              gap: 8,
              backgroundColor: file ? (dark ? "#1e3a8a22" : Tokens.brandSoft + "55") : "transparent",
              marginBottom: 8,
            }}
          >
            <Upload size={26} color={Tokens.brand} strokeWidth={2.2} />
            <Text
              numberOfLines={1}
              style={{
                fontSize: 13,
                color: dark ? Tokens.textDarkPrimary : Tokens.text,
                maxWidth: "90%",
              }}
            >
              {file ? file.name : "Choose a .xls, .xlsx or .csv"}
            </Text>
          </Pressable>
          <Text style={{ fontSize: 11, color: dark ? Tokens.textDimDark : Tokens.textDim, marginBottom: 20 }}>
            Max 5 MB. We read the file securely and never store it.
          </Text>

          <PrimaryButton
            label="Analyze statement"
            busy={busy}
            disabled={!accountId || !file}
            onPress={() => runPreview()}
          />
        </View>
      )}

      {/* ── Step 2: preview ───────────────────────────────────────────── */}
      {step === "preview" && stats && (
        <View>
          {/* Badges */}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 14 }}>
            {rec?.ok && rec.checked > 0 ? (
              <Badge tone="emerald" icon={<ShieldCheck size={12} color={Tokens.emerald} />} dark={dark}>
                Reconciled {rec.checked} rows
              </Badge>
            ) : (
              <Badge tone="amber" icon={<AlertTriangle size={12} color={Tokens.amber} />} dark={dark}>
                Balance not verified
              </Badge>
            )}
            {preview?.meta?.bankName ? (
              <Badge tone="neutral" dark={dark}>{preview.meta.bankName}</Badge>
            ) : null}
            {preview?.accountNumberMatches === true ? (
              <Badge tone="emerald" dark={dark}>Account matches</Badge>
            ) : preview?.accountNumberMatches === false ? (
              <Badge tone="amber" icon={<AlertTriangle size={12} color={Tokens.amber} />} dark={dark}>
                Account mismatch
              </Badge>
            ) : null}
          </View>

          {/* Stats */}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
            <Stat label="New" value={String(stats.newCount)} dark={dark} />
            <Stat label="Duplicates" value={String(stats.dupCount)} dark={dark} muted />
            <Stat label="Money in" value={formatCurrency(stats.income)} dark={dark} tone="emerald" />
            <Stat label="Money out" value={formatCurrency(stats.expense)} dark={dark} tone="rose" />
          </View>

          {/* Balance reconciliation note */}
          {typeof stats.closingBalance === "number" && (
            <View
              style={{
                borderRadius: 14,
                padding: 12,
                marginBottom: 14,
                backgroundColor: dark ? "#1e3a8a22" : Tokens.brandSoft + "66",
                borderWidth: 1,
                borderColor: dark ? Tokens.borderDark : Tokens.brandSoft,
              }}
            >
              <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                <Text style={{ fontSize: 13, color: dark ? Tokens.textMutedDark : Tokens.textMuted }}>
                  Statement closing balance
                </Text>
                <Text style={{ fontSize: 14, fontWeight: "800", color: dark ? Tokens.textDarkPrimary : Tokens.text }}>
                  {formatCurrency(stats.closingBalance)}
                </Text>
              </View>
              <Text style={{ fontSize: 11, color: dark ? Tokens.textDimDark : Tokens.textDim, marginTop: 4 }}>
                Your account will be reconciled to match the bank.
              </Text>
            </View>
          )}

          {/* Bulk re-categorize — tapping reveals an inline chip chooser. */}
          {otherCount > 0 && (
            <View style={{ marginBottom: 12 }}>
              <Pressable
                onPress={() => setPickerTarget(pickerTarget === "bulk" ? null : "bulk")}
                android_ripple={{ color: "rgba(0,0,0,0.06)" }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  borderRadius: 12,
                  backgroundColor: dark ? Tokens.cardSoftDark : Tokens.cardSoft,
                }}
              >
                <Text style={{ fontSize: 12.5, color: dark ? Tokens.textMutedDark : Tokens.textMuted }}>
                  {otherCount} uncategorized — set all
                </Text>
                <Text style={{ fontSize: 12.5, fontWeight: "700", color: Tokens.brand }}>
                  {pickerTarget === "bulk" ? "Close" : "Choose ›"}
                </Text>
              </Pressable>
              {pickerTarget === "bulk" && (
                <CategoryChips
                  dark={dark}
                  onPick={(c) => {
                    setAllOther(c);
                    setPickerTarget(null);
                  }}
                />
              )}
            </View>
          )}

          {/* Rows (capped) */}
          <View
            style={{
              borderRadius: 14,
              borderWidth: 1,
              borderColor: dark ? Tokens.borderDark : Tokens.border,
              overflow: "hidden",
              marginBottom: 16,
            }}
          >
            {rows.slice(0, MAX_PREVIEW_ROWS).map((r, i) => {
              const pal = getCategoryPalette(r.category);
              const open = pickerTarget === i;
              return (
                <View
                  key={`${r.date}|${r.amount}|${i}`}
                  style={{
                    borderTopWidth: i === 0 ? 0 : 1,
                    borderTopColor: dark ? Tokens.borderDark : Tokens.border,
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      paddingHorizontal: 10,
                      paddingVertical: 9,
                      opacity: r.isDuplicate ? 0.45 : 1,
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} style={{ fontSize: 12.5, color: dark ? Tokens.textDarkPrimary : Tokens.text }}>
                        {r.description}
                      </Text>
                      <Text style={{ fontSize: 10.5, color: dark ? Tokens.textDimDark : Tokens.textDim, marginTop: 2 }}>
                        {r.date}
                        {r.isDuplicate ? " · already imported" : ""}
                      </Text>
                    </View>
                    <Pressable
                      onPress={() =>
                        !r.isDuplicate && setPickerTarget(open ? null : i)
                      }
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 8,
                        backgroundColor: dark ? pal.bgDark : pal.bgLight,
                        borderWidth: open ? 1.5 : 0,
                        borderColor: Tokens.brand,
                      }}
                    >
                      <Text style={{ fontSize: 10.5, fontWeight: "700", color: dark ? pal.textDark : pal.textLight }}>
                        {r.category}
                      </Text>
                    </Pressable>
                    <Text
                      style={{
                        fontSize: 12.5,
                        fontWeight: "700",
                        color: r.type === "income" ? Tokens.emerald : Tokens.rose,
                        fontVariant: ["tabular-nums"],
                      }}
                    >
                      {r.type === "income" ? "+" : "-"}
                      {formatCurrency(r.amount)}
                    </Text>
                  </View>
                  {open && (
                    <View style={{ paddingHorizontal: 10, paddingBottom: 6 }}>
                      <CategoryChips
                        dark={dark}
                        onPick={(c) => {
                          setRowCategory(i, c);
                          setPickerTarget(null);
                        }}
                      />
                    </View>
                  )}
                </View>
              );
            })}
            {rows.length > MAX_PREVIEW_ROWS && (
              <Text
                style={{
                  fontSize: 11,
                  color: dark ? Tokens.textDimDark : Tokens.textDim,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  backgroundColor: dark ? Tokens.cardSoftDark : Tokens.cardSoft,
                }}
              >
                Showing first {MAX_PREVIEW_ROWS} of {rows.length}. All {newCount} new rows
                will be imported.
              </Text>
            )}
          </View>

          <View style={{ flexDirection: "row", gap: 10 }}>
            <Pressable
              onPress={() => {
                setStep("select");
                setPreview(null);
              }}
              style={{
                flex: 1,
                height: 52,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: dark ? Tokens.borderDark : Tokens.border,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Text style={{ fontSize: 15, fontWeight: "600", color: dark ? Tokens.textDarkPrimary : Tokens.text }}>
                Back
              </Text>
            </Pressable>
            <View style={{ flex: 1.4 }}>
              <PrimaryButton
                label={newCount === 0 ? "Sync balance" : `Import ${newCount}`}
                busy={busy}
                disabled={rows.length === 0 || busy}
                onPress={runCommit}
              />
            </View>
          </View>
        </View>
      )}

      {/* ── Step 3: done ──────────────────────────────────────────────── */}
      {step === "done" && result && (
        <View style={{ alignItems: "center", paddingVertical: 24, gap: 10 }}>
          <View
            style={{
              width: 64,
              height: 64,
              borderRadius: 999,
              backgroundColor: dark ? "#064e3b40" : Tokens.emeraldBg,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Check size={32} color={Tokens.emerald} strokeWidth={2.4} />
          </View>
          <Text style={{ fontSize: 17, fontWeight: "800", color: dark ? Tokens.textDarkPrimary : Tokens.text }}>
            {result.inserted > 0 ? `Imported ${result.inserted}` : "Balance synced"}
          </Text>
          {result.skipped > 0 ? (
            <Text style={{ fontSize: 12.5, color: dark ? Tokens.textMutedDark : Tokens.textMuted, textAlign: "center" }}>
              Skipped {result.skipped} duplicate{result.skipped === 1 ? "" : "s"} already in your history.
            </Text>
          ) : null}
          {typeof result.balance === "number" ? (
            <Text style={{ fontSize: 13, color: dark ? Tokens.textDarkPrimary : Tokens.text, textAlign: "center" }}>
              Balance is now{" "}
              <Text style={{ fontWeight: "800" }}>{formatCurrency(result.balance)}</Text>.
            </Text>
          ) : null}
          <View style={{ height: 8 }} />
          {/* Full-width so it matches the app's primary buttons instead of
              shrinking to the label inside the centered success column. */}
          <View style={{ width: "100%" }}>
            <PrimaryButton label="Done" busy={false} disabled={false} onPress={close} />
          </View>
        </View>
      )}

    </BottomSheet>
  );
}

// ── Inline category chooser ────────────────────────────────────────────────
// Rendered inline (not a stacked Modal — RN/iOS dislikes Modal-over-Modal, and
// the rest of the app selects via inline chips). Appears right where tapped.
function CategoryChips({
  dark,
  onPick,
}: {
  dark: boolean;
  onPick: (c: string) => void;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        gap: 6,
        padding: 10,
        marginTop: 8,
        borderRadius: 12,
        backgroundColor: dark ? Tokens.bgElevDark : Tokens.bgElev,
      }}
    >
      {categoryNames.map((c) => {
        const pal = getCategoryPalette(c);
        return (
          <Pressable
            key={c}
            onPress={() => onPick(c)}
            android_ripple={{ color: "rgba(0,0,0,0.08)" }}
            style={{
              paddingHorizontal: 12,
              paddingVertical: 7,
              borderRadius: 10,
              backgroundColor: dark ? pal.bgDark : pal.bgLight,
            }}
          >
            <Text style={{ fontSize: 12, fontWeight: "700", color: dark ? pal.textDark : pal.textLight }}>
              {c}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ── Small presentational helpers ───────────────────────────────────────────
function Label({ children, dark }: { children: React.ReactNode; dark: boolean }) {
  return (
    <Text
      style={{
        fontSize: 10.5,
        fontWeight: "800",
        color: dark ? Tokens.textDimDark : Tokens.textDim,
        letterSpacing: 0.8,
        textTransform: "uppercase",
        marginBottom: 8,
      }}
    >
      {children}
    </Text>
  );
}

function Stat({
  label,
  value,
  dark,
  tone,
  muted,
}: {
  label: string;
  value: string;
  dark: boolean;
  tone?: "emerald" | "rose";
  muted?: boolean;
}) {
  const color =
    tone === "emerald"
      ? Tokens.emerald
      : tone === "rose"
        ? Tokens.rose
        : muted
          ? dark ? Tokens.textDimDark : Tokens.textDim
          : dark ? Tokens.textDarkPrimary : Tokens.text;
  return (
    <View
      style={{
        flexGrow: 1,
        flexBasis: "46%",
        backgroundColor: dark ? Tokens.cardSoftDark : Tokens.cardSoft,
        borderRadius: 12,
        paddingHorizontal: 12,
        paddingVertical: 10,
      }}
    >
      <Text style={{ fontSize: 10.5, color: dark ? Tokens.textMutedDark : Tokens.textMuted }}>{label}</Text>
      <Text style={{ fontSize: 15, fontWeight: "800", color }} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

function Badge({
  children,
  tone,
  icon,
  dark,
}: {
  children: React.ReactNode;
  tone: "emerald" | "amber" | "neutral";
  icon?: React.ReactNode;
  dark: boolean;
}) {
  const bg =
    tone === "emerald"
      ? dark ? "#064e3b40" : Tokens.emeraldBg
      : tone === "amber"
        ? dark ? "#78350f40" : Tokens.amberBg
        : dark ? Tokens.cardSoftDark : Tokens.bgElev;
  const fg =
    tone === "emerald" ? Tokens.emerald : tone === "amber" ? Tokens.amber : dark ? Tokens.textMutedDark : Tokens.textMuted;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        backgroundColor: bg,
      }}
    >
      {icon}
      <Text style={{ fontSize: 11, fontWeight: "700", color: fg }}>{children}</Text>
    </View>
  );
}

function PrimaryButton({
  label,
  busy,
  disabled,
  onPress,
}: {
  label: string;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      android_ripple={{ color: "rgba(255,255,255,0.18)" }}
      style={{
        height: 52,
        borderRadius: 14,
        backgroundColor: Tokens.brand,
        alignItems: "center",
        justifyContent: "center",
        opacity: disabled || busy ? 0.5 : 1,
        overflow: "hidden",
      }}
    >
      {busy ? (
        <ActivityIndicator color="#fff" />
      ) : (
        <Text style={{ color: "#fff", fontSize: 15, fontWeight: "700" }}>{label}</Text>
      )}
    </Pressable>
  );
}
