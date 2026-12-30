import { t } from "@lingui/core/macro";
import type { CardRow } from "@rakazo/core";
import type { AskRow as Row } from "@rakazo/i18n/approval-card";
import { detailLayout, isLongFact, showAllLabel } from "@rakazo/i18n/approval-card";
import { fontWeight, typeScale } from "@rakazo/ui-tokens";
import { useState } from "react";
import type { TextStyle, ViewProps } from "react-native";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { ReadingSheet } from "../messages/select-text-sheet";
import { NativeSymbol } from "../native/native-symbol";

/** Names at the edge and values inside it, also where a line wraps, so none passes for the other. */
export function AskRow({
  row: { name, text },
  style,
  onLayout,
}: { row: CardRow; style: TextStyle } & Pick<ViewProps, "onLayout">) {
  const tokens = useMobileTokens();
  const named = name !== undefined;
  const { fontFamily: _, ...plain } = style;
  return (
    <View onLayout={onLayout} style={styles.row}>
      {named ? (
        <Text style={[plain, styles.name, { color: tokens.mutedForeground }]}>{`${name}: `}</Text>
      ) : null}
      <Text
        style={[
          style,
          styles.text,
          named && [styles.value, { color: tokens.foreground }],
          named && text.includes("\n") && [styles.lines, { borderColor: tokens.border }],
        ]}
      >
        {text}
      </Text>
    </View>
  );
}

/**
 * A card's detail, cut where it would push the answers away. What it does not show to its end is
 * named or counted right above the answers, since any value may be who a call reaches. That line
 * is held to two lines, so that the rows above it stay on the screen with the answers. The whole
 * opens on a sheet: a chat grows upward, so a longer card would take its first rows off the screen.
 * A notice is never cut, however long it is. Facts the card itself states stand in a table, and what
 * folds away opens from that table's last line.
 */
export function AskDetail({
  rows: all,
  folded,
  style,
}: {
  rows: Row[];
  folded?: boolean;
  style: TextStyle;
}) {
  const tokens = useMobileTokens();
  const { height } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const [ends, setEnds] = useState<number[]>([]);
  const { explains, rows, inCard, hiddenAfter } = detailLayout(all, folded);
  const maxHeight = Math.max(height * 0.3, ends[rows.findIndex(({ notice }) => notice)] ?? 0);
  const from = ends.findIndex((end) => end > maxHeight);
  const hidden = hiddenAfter(from < 0 ? rows.length : from);
  const reasons = explains.filter(({ name }) => name === undefined);
  const facts = explains.filter(({ name }) => name !== undefined);
  const line = { borderColor: tokens.border };
  const table = [styles.table, line, { backgroundColor: tokens.background }];
  const button = hidden.length ? (
    <Pressable
      accessibilityRole="button"
      onPress={() => setOpen(true)}
      style={[styles.all, folded && [styles.fact, facts.length > 0 && [styles.under, line]]]}
    >
      <Text numberOfLines={2} style={[styles.allLabel, { color: tokens.foreground }]}>
        {folded ? t`Details` : showAllLabel(hidden)}
      </Text>
      {folded ? (
        <NativeSymbol
          ios="chevron.forward"
          android="chevron-forward"
          size={13}
          color={tokens.mutedForeground}
        />
      ) : null}
    </Pressable>
  ) : null;
  return (
    <View style={styles.detail}>
      {reasons.map(({ text }, index) => (
        <Text key={index} style={[typeScale.secondary, { color: tokens.mutedForeground }]}>
          {text}
        </Text>
      ))}
      {facts.length || (folded && button) ? (
        <View style={table}>
          {facts.map(({ name, text }, index) => (
            <View key={index} style={[styles.fact, index > 0 && [styles.under, line]]}>
              <Text style={[typeScale.secondary, { color: tokens.mutedForeground }]}>{name}</Text>
              <Text
                style={[styles.said, { color: tokens.foreground }, isLongFact(text) && styles.long]}
              >
                {text}
              </Text>
            </View>
          ))}
          {folded ? button : null}
        </View>
      ) : null}
      {inCard.length ? (
        <View style={[table, styles.values]}>
          <View style={hidden.length ? { maxHeight, overflow: "hidden" } : undefined}>
            {inCard.map((row, index) => (
              <AskRow
                key={index}
                row={row}
                style={style}
                onLayout={({ nativeEvent: { layout } }) =>
                  setEnds((now) => Object.assign([...now], { [index]: layout.y + layout.height }))
                }
              />
            ))}
          </View>
        </View>
      ) : null}
      {folded ? null : button}
      {open ? (
        <ReadingSheet visible onClose={() => setOpen(false)}>
          {rows.map((row, index) => (
            <AskRow key={index} row={row} style={style} />
          ))}
        </ReadingSheet>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  detail: { marginTop: 6, gap: 10 },
  table: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  values: { paddingHorizontal: 14, paddingVertical: 10 },
  fact: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  under: { borderTopWidth: StyleSheet.hairlineWidth },
  said: {
    ...typeScale.secondary,
    flexShrink: 1,
    marginStart: "auto",
    textAlign: "right",
    fontWeight: fontWeight.medium,
  },
  long: { flexBasis: "100%", textAlign: "auto", fontWeight: fontWeight.regular },
  allLabel: { ...typeScale.secondary, flexShrink: 1, fontWeight: fontWeight.medium },
  row: { flexDirection: "row", flexWrap: "wrap" },
  name: { fontWeight: fontWeight.medium },
  text: { flexShrink: 1 },
  value: { marginStart: 12 },
  lines: { flexBasis: "100%", borderStartWidth: 1, paddingStart: 10 },
  all: { minHeight: 44, justifyContent: "center" },
});
