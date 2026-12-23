import type { PersonConnection } from "@rakazo/contracts";
import { typeScale } from "@rakazo/ui-tokens";
import { ActivityIndicator, Text } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { FormModalSheet } from "../native/form-modal-sheet";
import { NativeActionButton as Button } from "../native/native-action-button";
import { NativeSymbol } from "../native/native-symbol";
import { SettingsGroup, SettingsRow } from "../settings/settings-group";
import { MenuPicker } from "../ui/menu-picker";
import type { PhoneDialogs } from "./people-connections";
import type { useMatchRequest } from "./person-matches";
import { useMatches, useMatchSheet, useTodayMatches } from "./person-matches";

function useTexts() {
  const c = useMobileTokens();
  return {
    muted: [typeScale.caption, { color: c.mutedForeground }],
    plain: [typeScale.secondary, { color: c.foreground }],
    strong: [typeScale.secondary, { color: c.foreground, fontWeight: "600" as const }],
  };
}

type ListProps = { people: PersonConnection[]; phone: PhoneDialogs; todo?: boolean };
/** 주고받은 약속 부탁. 하나도 없으면 목록의 자리를 만들지 않는다. */
export function PersonMatches({ people, phone, todo }: ListProps) {
  const { muted } = useTexts();
  const matches = useMatches(people, todo);
  return (
    <>
      {matches.hint ? <Text style={muted}>{matches.hint}</Text> : null}
      <SettingsGroup label="약속">
        {matches.rows.map(({ match, name, turn, ...row }) => (
          <SettingsRow
            key={match.id}
            {...row}
            prominent={turn}
            chevron="right"
            onPress={() => matches.open(match, name)}
          />
        ))}
      </SettingsGroup>
      {matches.notice ? (
        <Text accessibilityLiveRegion="polite" style={muted}>
          {matches.notice}
        </Text>
      ) : null}
      {matches.sheet ? (
        <MatchSheet {...matches.sheet} phone={phone} onClose={matches.close} />
      ) : null}
    </>
  );
}

/** 오늘 화면에는 내가 할 일이 있는 부탁만 보이고, 없으면 자리를 만들지 않는다. */
export function TodayMatches({ phone }: Pick<ListProps, "phone">) {
  const { muted } = useTexts();
  const { people, trouble } = useTodayMatches();
  return (
    <>
      {trouble ? <Text style={muted}>{trouble}</Text> : null}
      {people ? <PersonMatches people={people} phone={phone} todo /> : null}
    </>
  );
}

function MatchSheet(props: Parameters<typeof useMatchSheet>[0]) {
  const c = useMobileTokens();
  const { muted, plain, strong } = useTexts();
  const sheet = useMatchSheet(props);
  const { busy, leave } = sheet;
  return (
    <FormModalSheet title={sheet.title} busy={busy} onClose={() => props.onClose()}>
      {sheet.text ? <Text style={plain}>{sheet.text}</Text> : null}
      {sheet.booked ? null : (
        <SettingsGroup>
          <SettingsRow title="부탁한 날" detail={sheet.asked} />
          <SettingsRow title="길이" value={sheet.length} />
        </SettingsGroup>
      )}
      {sheet.loading ? <ActivityIndicator /> : null}
      {sheet.trouble ? (
        <>
          <Text style={plain}>{sheet.trouble}</Text>
          <Button label="다시 불러오기" prominence="secondary" fill onPress={sheet.retry} />
        </>
      ) : null}
      {sheet.none ? <Text style={plain}>{sheet.none}</Text> : null}
      <SettingsGroup label={sheet.booked ? "잡은 시각" : "시각"}>
        {sheet.times.map(({ key, checked, ...row }) => (
          <SettingsRow
            key={key}
            {...row}
            disabled={busy}
            {...(checked === undefined
              ? null
              : {
                  accessibilityRole: "checkbox",
                  accessibilityState: { checked, disabled: busy },
                  leading: (
                    <NativeSymbol
                      ios={checked ? "checkmark.circle.fill" : "circle"}
                      android={checked ? "checkmark-circle" : "ellipse-outline"}
                      color={checked ? c.link : c.mutedForeground}
                    />
                  ),
                })}
          />
        ))}
      </SettingsGroup>
      {sheet.canMore ? (
        <Button
          label="다른 시각 더 찾기 (한 번만)"
          prominence="secondary"
          fill
          disabled={busy}
          onPress={sheet.more}
        />
      ) : null}
      {sheet.all ? <Text style={muted}>더 찾을 수 있는 시각은 없어요.</Text> : null}
      {sheet.consent ? <Text style={strong}>{sheet.consent}</Text> : null}
      {sheet.choosing && sheet.times.length ? (
        <Button
          label={sheet.offerLabel}
          disabled={!sheet.canOffer}
          busy={busy}
          onPress={sheet.offer}
        />
      ) : null}
      {sheet.sent ? (
        <Text accessibilityLiveRegion="polite" style={plain}>
          고른 시각을 보냈어요.
        </Text>
      ) : null}
      {sheet.booked ? (
        <Button label="캘린더 열기" prominence="secondary" fill onPress={sheet.openCalendar} />
      ) : null}
      {sheet.limits ? <Text style={muted}>{sheet.limits}</Text> : null}
      {leave ? (
        <>
          <Button
            label={leave.label}
            prominence="secondary"
            fill
            disabled={busy}
            onPress={sheet.end}
          />
          <Text style={muted}>{leave.hint}</Text>
        </>
      ) : null}
    </FormModalSheet>
  );
}

/** 사람을 누른 창 안에서 바뀌는 내용. 창을 새로 열면 아이폰에서 뜨지 않을 수 있다. */
export function MatchRequestForm({ request }: { request: ReturnType<typeof useMatchRequest> }) {
  const { muted, plain, strong } = useTexts();
  const { busy } = request;
  return (
    <>
      <SettingsGroup footer={request.range}>
        {request.fields.map(({ key, ...field }) => (
          <MenuPicker key={key} {...field} disabled={busy} />
        ))}
      </SettingsGroup>
      <Text style={plain}>{request.shows}</Text>
      {request.telling || request.nothing ? (
        <Text style={strong}>{request.telling || request.nothing}</Text>
      ) : null}
      <Button
        label="부탁하기"
        busy={busy}
        disabled={request.nothing !== ""}
        onPress={request.submit}
      />
      <Text style={muted}>{request.notes}</Text>
    </>
  );
}
