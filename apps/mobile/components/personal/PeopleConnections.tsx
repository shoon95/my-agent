import { PERSON_LABEL_MAX_LENGTH } from "@rakazo/core";
import { typeScale } from "@rakazo/ui-tokens";
import { ActivityIndicator, Alert, Share, StyleSheet, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { FormModalSheet } from "../native/form-modal-sheet";
import { NativeActionButton as Button } from "../native/native-action-button";
import { SettingsGroup, SettingsInputRow, SettingsRow } from "../settings/settings-group";
import { MenuPicker } from "../ui/menu-picker";
import { MatchRequestForm, PersonMatches } from "./PersonMatches";
import type { PhoneDialogs } from "./people-connections";
import { DAYS, usePeople, usePersonSheet } from "./people-connections";
import { useMatchRequest } from "./person-matches";

/** 기기의 창. 오늘 화면도 함께 쓴다. */
export const phone: PhoneDialogs = {
  tell: (title, body, then) =>
    Alert.alert(title, body, [{ text: "확인", onPress: () => then?.() }]),
  confirm: ({ title, body, action, destructive, onAction, onClose }) =>
    Alert.alert(
      title,
      body,
      [
        { text: "취소", style: "cancel", onPress: onClose },
        { text: action, style: destructive ? "destructive" : "default", onPress: onAction },
      ],
      { cancelable: true, onDismiss: onClose },
    ),
  share: (message) => Share.share({ message }),
};

const OPENERS = [
  ["invite", "초대 보내기"],
  ["join", "받은 초대 열기"],
] as const;

/** 같은 서버의 다른 사람과 서로 동의해 잇는다. 이 기능이 없는 서버에서는 아무것도 보이지 않는다. */
export function PeopleConnections() {
  const c = useMobileTokens();
  const people = usePeople(phone);
  if (people.shown === "nothing") return null;
  if (people.shown === "loading") return <ActivityIndicator />;
  const muted = [typeScale.caption, { color: c.mutedForeground }];
  return (
    <>
      <Text accessibilityRole="header" style={[typeScale.cardTitle, { color: c.foreground }]}>
        다른 사람과 연결
      </Text>
      <Text style={muted}>
        같은 서버를 쓰는 사람과 서로 동의해 이어 둬요. 새 소식은 알림으로 오지 않으니 여기서 확인해
        주세요.
      </Text>
      {people.all ? <PersonMatches people={people.all} phone={phone} /> : null}
      <SettingsGroup accessibilityLabel="다른 사람과 연결">
        {people.rows.map(({ person, ...row }) => (
          <SettingsRow
            key={person.id}
            {...row}
            disabled={people.unblocking}
            chevron="right"
            onPress={() => people.show(person)}
          />
        ))}
        {(people.known ? OPENERS : []).map(([sheet, title]) => (
          <SettingsRow key={sheet} title={title} tinted onPress={() => people.show(sheet)} />
        ))}
        <SettingsRow
          key="refresh"
          title={people.known ? "목록 새로고침" : "다시 불러오기"}
          tinted
          disabled={people.fetching}
          dimmed={people.fetching}
          onPress={people.refresh}
        />
      </SettingsGroup>
      {people.trouble ? <Text style={muted}>{people.trouble}</Text> : null}
      {people.notice ? (
        <Text accessibilityLiveRegion="polite" style={muted}>
          {people.notice}
        </Text>
      ) : null}
      {people.opened ? (
        <PersonSheet
          opened={people.opened}
          phone={phone}
          onClose={people.close}
          reload={people.refresh}
        />
      ) : null}
    </>
  );
}

function PersonSheet(props: Parameters<typeof usePersonSheet>[0]) {
  const c = useMobileTokens();
  const sheet = usePersonSheet(props);
  const { person, busy, hours } = sheet;
  const request = useMatchRequest({ ...props, person, unsaved: sheet.unsaved });
  const muted = [typeScale.caption, { color: c.mutedForeground }];
  if (request.asking)
    return (
      <FormModalSheet title="약속 잡기" busy={request.busy} onClose={() => props.onClose()}>
        <MatchRequestForm request={request} />
      </FormModalSheet>
    );
  return (
    <FormModalSheet
      title={sheet.title}
      confirmLabel={sheet.submitLabel}
      canConfirm={sheet.canSubmit}
      busy={busy}
      onClose={() => props.onClose()}
      onConfirm={sheet.submit}
      automaticallyAdjustKeyboardInsets
    >
      {request.canAsk ? (
        <>
          <Button
            label="약속 잡기"
            onPress={request.start}
            disabled={busy || request.blocked !== ""}
          />
          {request.blocked ? <Text style={muted}>{request.blocked}</Text> : null}
        </>
      ) : null}
      {sheet.pasting ? (
        <SettingsGroup footer={sheet.pastedHint}>
          <SettingsInputRow
            accessibilityLabel="받은 초대"
            placeholder="받은 초대 메시지"
            value={sheet.pasted}
            onChangeText={sheet.setPasted}
            editable={!busy}
            multiline
            maxLength={2000}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect={false}
          />
        </SettingsGroup>
      ) : null}
      {sheet.theirs !== null ? (
        <SettingsGroup label="상대의 이름" footer={sheet.theirsHint}>
          <SettingsRow title={sheet.theirs} />
        </SettingsGroup>
      ) : null}
      {person ? null : (
        <SettingsGroup
          label="상대에게 보이는 것"
          footer="내 이름만 보여요. 메일 주소, 달력, 내가 상대에게 붙인 이름, 내가 정한 요일과 시간은 보이지 않아요. 달력의 빈 시간은 내가 약속을 부탁하거나 되는 시각을 보낼 때만 몇 개 보여요."
        >
          <SettingsRow title={sheet.mine} detail={sheet.mineHint} />
          {sheet.reloadMine ? (
            <SettingsRow
              key="reload"
              title="다시 불러오기"
              tinted
              disabled={sheet.readingMine}
              dimmed={sheet.readingMine}
              onPress={sheet.reloadMine}
            />
          ) : (
            <SettingsRow
              key="rename"
              title="이름 바꾸기"
              tinted
              chevron="right"
              disabled={busy}
              onPress={sheet.changeMine}
            />
          )}
        </SettingsGroup>
      )}
      {sheet.filling ? (
        <>
          <SettingsGroup label="내가 부를 이름" footer={sheet.labelHint}>
            <SettingsInputRow
              accessibilityLabel="내가 부를 이름"
              placeholder="예) 민수"
              value={sheet.label}
              onChangeText={sheet.setLabel}
              editable={!busy}
              maxLength={PERSON_LABEL_MAX_LENGTH}
            />
          </SettingsGroup>
          <View accessibilityLabel="요일" style={styles.days}>
            {DAYS.map(([day, name]) => (
              <Button
                key={day}
                label={name}
                accessibilityLabel={`${name}요일`}
                fill
                style={styles.day}
                selected={hours.days.includes(day)}
                disabled={busy}
                onPress={() => sheet.toggleDay(day)}
              />
            ))}
          </View>
          <SettingsGroup
            footer={`함께 비는 시간은 두 사람이 정한 요일과 시간 안에서만 찾아요. 이 앱의 달력에 있는 일정만 봐요. ${hours.timeZone} 기준이에요.`}
          >
            <MenuPicker
              key="start"
              label="시작"
              value={String(hours.startMinute)}
              choices={sheet.starts}
              disabled={busy}
              onChange={sheet.setStart}
            />
            <MenuPicker
              key="end"
              label="끝"
              value={String(hours.endMinute)}
              choices={sheet.ends}
              disabled={busy}
              onChange={sheet.setEnd}
            />
          </SettingsGroup>
        </>
      ) : null}
      {sheet.calendarOff ? (
        <Text style={muted}>
          이 연결을 정한 공간을 지금은 혼자 쓰고 있지 않아 달력을 쓰지 않아요. 혼자 쓰는 공간에서
          다시 저장하면 그 공간의 달력으로 바뀌어요.
        </Text>
      ) : null}
      {props.opened === "invite" ? (
        <>
          <Button
            label={sheet.inviteLabel}
            disabled={!sheet.canInvite}
            busy={busy}
            onPress={sheet.sendInvite}
          />
          <Text style={muted}>{sheet.inviteHint}</Text>
        </>
      ) : null}
      {person ? (
        <>
          <Button
            label={person.state === "connected" ? "연결 끊기" : "연결하지 않기"}
            prominence="secondary"
            fill
            disabled={busy}
            onPress={() => sheet.end(false)}
          />
          <Button
            label="차단"
            prominence="destructive"
            disabled={busy}
            onPress={() => sheet.end(true)}
          />
        </>
      ) : null}
    </FormModalSheet>
  );
}

const styles = StyleSheet.create({
  days: { flexDirection: "row", gap: 4 },
  day: { flex: 1, paddingHorizontal: 0 },
});
