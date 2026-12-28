import { t } from "@lingui/core/macro";
import type { CardRow } from "@rakazo/core";
import type { AskRow as Row } from "@rakazo/i18n/approval-card";
import { showAllLabel } from "@rakazo/i18n/approval-card";
import { fontWeight, typeScale } from "@rakazo/ui-tokens";
import { useState } from "react";
import type { TextStyle, ViewProps } from "react-native";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { ReadingSheet } from "../messages/select-text-sheet";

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
 * A notice is never cut, however long it is.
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
  const explains = all.filter((row) => row.explains);
  const rows = all.filter((row) => !row.explains);
  const { height } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const [ends, setEnds] = useState<number[]>([]);
  const maxHeight = Math.max(height * 0.3, ends[rows.findIndex(({ notice }) => notice)] ?? 0);
  const from = ends.findIndex((end) => end > maxHeight);
  const hidden = folded ? rows : from < 0 ? [] : rows.slice(from);
  return (
    <View style={styles.detail}>
      {explains.map(({ text }, index) => (
        <Text key={index} style={[styles.explains, { color: tokens.foreground }]}>
          {text}
        </Text>
      ))}
      <View style={hidden.length && !folded ? { maxHeight, overflow: "hidden" } : undefined}>
        {(folded ? [] : rows).map((row, index) => (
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
      {hidden.length ? (
        <Pressable accessibilityRole="button" onPress={() => setOpen(true)} style={styles.all}>
          <Text
            numberOfLines={2}
            style={{
              ...typeScale.secondary,
              color: tokens.foreground,
              fontWeight: fontWeight.medium,
            }}
          >
            {folded ? t`Details` : showAllLabel(hidden)}
          </Text>
        </Pressable>
      ) : null}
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
  detail: { marginTop: 8 },
  explains: { ...typeScale.secondary, marginBottom: 6 },
  row: { flexDirection: "row", flexWrap: "wrap" },
  name: { fontWeight: fontWeight.medium },
  text: { flexShrink: 1 },
  value: { marginStart: 12 },
  lines: { flexBasis: "100%", borderStartWidth: 1, paddingStart: 10 },
  all: { minHeight: 44, justifyContent: "center" },
});
