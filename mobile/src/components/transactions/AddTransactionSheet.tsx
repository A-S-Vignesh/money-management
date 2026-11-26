// AddTransactionSheet — the full add/edit flow as a single bottom sheet.
// Composes: TypeSegment, AmountDisplay, Keypad, Description input,
// CategoryPicker, AccountPicker(s), DateStrip, Save button.

import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";
import { ArrowRight, Check } from "lucide-react-native";
import dayjs from "dayjs";

import { Tokens } from "@/lib/design";
import { hapticMedium } from "@/lib/haptics";
import { createTransactionSchema, updateTransactionSchema } from "@/_shared";
import { moneyAmount } from "@/_shared/validations/money";
import {
  parseNumberInput,
  serverFieldErrors,
  validateForm,
  type FieldErrors,
} from "@/lib/validation";
import {
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
} from "@/lib/transactionCategories";
import { useAccounts } from "@/hooks/useAccounts";
import {
  useAddTransaction,
  useUpdateTransaction,
  type TransactionDoc,
} from "@/hooks/useTransactions";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { FieldError } from "@/components/ui/FieldError";

import { AccountPicker } from "./AccountPicker";
import { AmountDisplay } from "./AmountDisplay";
import { CategoryPicker } from "./CategoryPicker";
import { DateStrip } from "./DateStrip";
import { Keypad } from "./Keypad";
import { SheetHeader } from "./SheetHeader";
import { TypeSegment, type TxType } from "./TypeSegment";
import { useColorScheme } from "@/hooks/useAppColorScheme";

interface Props {
  visible: boolean;
  onClose: () => void;
  /** Pass an existing transaction to switch to edit mode. */
  editing?: TransactionDoc | null;
  /** Initial type when adding (e.g. Dashboard "Send" → "expense"). */
  initialType?: TxType;
}

export function AddTransactionSheet({
  visible,
  onClose,
  editing,
  initialType,
}: Props) {
  const scheme = useColorScheme();
  const dark = scheme === "dark";

  // ── Form state ──────────────────────────────────────────────────
  const [type, setType] = useState<TxType>(
    editing?.type ?? initialType ?? "expense",
  );
  const [amount, setAmount] = useState<string>(
    editing ? String(editing.amount) : "",
  );
  const [description, setDescription] = useState<string>(
    editing?.description ?? "",
  );
  const [category, setCategory] = useState<string>(editing?.category ?? "Food");
  const [fromAccountId, setFromAccountId] = useState<string>(
    editing?.fromAccountId ?? "",
  );
  const [toAccountId, setToAccountId] = useState<string>(
    editing?.toAccountId ?? "",
  );
  const [date, setDate] = useState<string>(
    editing?.date
      ? dayjs(editing.date).format("YYYY-MM-DD")
      : dayjs().format("YYYY-MM-DD"),
  );
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const clearError = (...fields: string[]) =>
    setErrors((p) =>
      fields.some((f) => p[f]) ? { ...p, ...Object.fromEntries(fields.map((f) => [f, undefined])) } : p,
    );

  // Reset form when sheet opens fresh (no editing) so previous values don't bleed.
  useEffect(() => {
    if (!visible) return;
    setErrors({});
    if (editing) return; // keep editing state
    setType(initialType ?? "expense");
    setAmount("");
    setDescription("");
    setCategory(initialType === "income" ? "Salary" : "Food");
    setFromAccountId("");
    setToAccountId("");
    setDate(dayjs().format("YYYY-MM-DD"));
  }, [visible, editing, initialType]);

  // ── Hooks ───────────────────────────────────────────────────────
  const { data: accounts = [] } = useAccounts({ includeGoals: true });
  const addMut = useAddTransaction();
  const updateMut = useUpdateTransaction(editing?._id ?? "");

  // Default account selection once accounts arrive.
  useEffect(() => {
    if (!accounts.length || editing) return;
    const usable = accounts.filter(
      (a) => !a.isSystem && !a.isDeleted && a.type !== "investment",
    );
    if (type === "expense") {
      if (!fromAccountId && usable[0]) setFromAccountId(usable[0]._id);
    }
    if (type === "income") {
      if (!toAccountId && usable[0]) setToAccountId(usable[0]._id);
    }
    if (type === "transfer") {
      if (!fromAccountId && usable[0]) setFromAccountId(usable[0]._id);
      if (!toAccountId && usable[1]) setToAccountId(usable[1]._id);
    }
  }, [accounts, type, fromAccountId, toAccountId, editing]);

  const categories = useMemo(
    () => (type === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES),
    [type],
  );

  // ── Submit ──────────────────────────────────────────────────────
  const submit = async () => {
    if (submitting) return;
    const numericAmount = parseNumberInput(amount);
    const baseBody = {
      amount: numericAmount,
      date,
      description: description.trim(),
    };
    let body: Record<string, unknown>;
    if (type === "transfer") {
      body = {
        ...baseBody,
        type: "transfer",
        fromAccountId,
        toAccountId,
        category: "Transfer",
      };
    } else if (type === "income") {
      body = {
        ...baseBody,
        type: "income",
        toAccountId,
        category,
      };
    } else {
      body = {
        ...baseBody,
        type: "expense",
        fromAccountId,
        category,
      };
    }
    // Shared create/update schema + the server money rule (≤ 2 decimals).
    const check = validateForm(
      editing ? updateTransactionSchema : createTransactionSchema,
      body,
      { amount: { schema: moneyAmount("Amount"), value: numericAmount } },
    );
    const errs: FieldErrors = check.ok ? {} : { ...check.errors };
    if (type === "transfer" && fromAccountId && fromAccountId === toAccountId) {
      errs.toAccountId ??= "Pick two different accounts";
    }
    if (Object.values(errs).some(Boolean)) {
      setErrors(errs);
      return;
    }
    setErrors({});
    // Fire a medium-impact haptic on tap so the user gets feedback
    // immediately, before the network request resolves. Success/error
    // haptics are fired separately by the toast pipeline.
    hapticMedium();
    setSubmitting(true);
    try {
      if (editing) {
        // PUT only takes the editable fields — we send everything (server
        // ignores type changes on edit, but keeps the rest in sync).
        await updateMut.mutateAsync(body as never);
      } else {
        await addMut.mutateAsync(body as never);
      }
      onClose();
    } catch (err) {
      const e = err as { message?: string; fields?: Record<string, string[]> };
      const fieldErrs = serverFieldErrors(e.fields);
      if (Object.keys(fieldErrs).length) {
        setErrors(fieldErrs);
      } else {
        Alert.alert(
          editing ? "Couldn't update transaction" : "Couldn't save transaction",
          e.message ?? "Try again.",
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetHeader
        title={editing ? "Edit transaction" : "Add transaction"}
        onClose={onClose}
      />

      <TypeSegment
        value={type}
        onChange={(t) => {
          setType(t);
          setErrors({});
        }}
        disabled={!!editing}
      />

      <AmountDisplay amount={amount} />
      <View style={{ alignItems: "center" }}>
        <FieldError message={errors.amount} spacing={10} />
      </View>
      <View style={{ marginBottom: 18 }}>
        <Keypad
          value={amount}
          onChange={(v) => {
            setAmount(v);
            clearError("amount");
          }}
        />
      </View>

      {/* Description */}
      <TextInput
        placeholder="What was it for?"
        placeholderTextColor={dark ? Tokens.textDimDark : Tokens.textDim}
        value={description}
        onChangeText={(v) => {
          setDescription(v);
          clearError("description");
        }}
        style={{
          height: 44,
          paddingHorizontal: 14,
          borderRadius: 14,
          backgroundColor: dark ? Tokens.cardSoftDark : Tokens.card,
          borderWidth: 1,
          borderColor: dark ? Tokens.borderDark : Tokens.border,
          color: dark ? Tokens.textDarkPrimary : Tokens.text,
          fontSize: 14,
          marginBottom: errors.description ? 8 : 14,
        }}
      />
      <FieldError message={errors.description} />

      {/* Category (hidden for transfer) */}
      {type !== "transfer" ? (
        <View style={{ marginBottom: 16 }}>
          <CategoryPicker
            value={category}
            onChange={(c) => {
              setCategory(c);
              clearError("category");
            }}
            categories={categories}
          />
          <View style={{ height: errors.category ? 8 : 0 }} />
          <FieldError message={errors.category} spacing={0} />
        </View>
      ) : null}

      {/* Accounts */}
      {type === "transfer" ? (
        <View style={{ marginBottom: 16, gap: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Text
              className="text-fg-muted dark:text-fg-dark-muted text-[10.5px] font-bold uppercase"
              style={{ letterSpacing: 0.5, flex: 1 }}
            >
              Transfer between accounts
            </Text>
            <Pressable
              onPress={() => {
                const a = fromAccountId;
                setFromAccountId(toAccountId);
                setToAccountId(a);
              }}
              hitSlop={8}
              android_ripple={{ color: dark ? Tokens.borderDark : Tokens.bgElev, borderless: true }}
              style={{
                width: 30,
                height: 30,
                borderRadius: 99,
                backgroundColor: dark ? Tokens.bgElevDark : Tokens.bgElev,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <ArrowRight
                size={14}
                color={dark ? Tokens.textMutedDark : Tokens.textMuted}
                strokeWidth={2.4}
              />
            </Pressable>
          </View>
          {/* From + To stacked vertically — each is a full-width horizontal
              account rail so the user can scroll through all accounts.
              The old side-by-side layout cramped both pickers and made the
              horizontal scroll feel jammed against the swap button. */}
          <AccountPicker
            label="From"
            value={fromAccountId}
            onChange={(id) => {
              setFromAccountId(id);
              clearError("fromAccountId", "toAccountId");
            }}
            accounts={accounts}
            excludeId={toAccountId}
          />
          <AccountPicker
            label="To"
            value={toAccountId}
            onChange={(id) => {
              setToAccountId(id);
              clearError("fromAccountId", "toAccountId");
            }}
            accounts={accounts}
            excludeId={fromAccountId}
          />
          <FieldError message={errors.fromAccountId ?? errors.toAccountId} spacing={0} />
        </View>
      ) : (
        <View style={{ marginBottom: 16 }}>
          <AccountPicker
            label={type === "income" ? "Deposit to" : "Paid from"}
            value={type === "income" ? toAccountId : fromAccountId}
            onChange={(id) => {
              if (type === "income") setToAccountId(id);
              else setFromAccountId(id);
              clearError("fromAccountId", "toAccountId");
            }}
            accounts={accounts}
          />
          <View style={{ height: errors.fromAccountId || errors.toAccountId ? 8 : 0 }} />
          <FieldError message={errors.fromAccountId ?? errors.toAccountId} spacing={0} />
        </View>
      )}

      {/* Date */}
      <View style={{ marginBottom: 18 }}>
        <DateStrip value={date} onChange={setDate} />
      </View>
      <FieldError message={errors.date ?? errors.type ?? errors._form} />

      {/* Save — flat style only. NativeWind's Pressable wrapper drops
          function-style props (the entire button shape vanished and just
          left bare text). Use android_ripple for press feedback instead. */}
      <Pressable
        onPress={submit}
        disabled={submitting}
        android_ripple={{ color: "rgba(255,255,255,0.18)" }}
        style={{
          height: 52,
          borderRadius: 16,
          backgroundColor: Tokens.brand,
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "row",
          gap: 8,
          opacity: submitting ? 0.5 : 1,
          shadowColor: Tokens.brand,
          shadowOpacity: 0.4,
          shadowRadius: 14,
          shadowOffset: { width: 0, height: 8 },
          elevation: 6,
          overflow: "hidden",
        }}
      >
        {submitting ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <>
            <Text
              style={{
                color: "#fff",
                fontSize: 15,
                fontWeight: "600",
                letterSpacing: -0.1,
              }}
            >
              {editing ? "Save changes" : "Save transaction"}
            </Text>
            <Check size={17} color="#fff" strokeWidth={2.5} />
          </>
        )}
      </Pressable>
    </BottomSheet>
  );
}
