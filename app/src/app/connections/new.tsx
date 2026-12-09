import { router } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { OptionRow } from '@/features/bots/parts';
import { type ConnectionDraft, type ConnectionErrors, type ConnectionField, emptyConnection, LIMITS, validateConnection } from '@/features/connections/form';
import { useCreateConnection } from '@/features/connections/hooks';
import { PLAIN } from '@/features/connections/parts';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, ScreenHeader, TextField } from '@/shared/ui/ui';

/**
 * 연결 추가(connections/new): 이름, MCP 서버 주소, 인증(없음·토큰). 추가하면 서버가 도구 목록을 받아 오고,
 * 받지 못해도 연결은 남으니 연결 화면으로 바꿔 까닭(?added=까닭)과 고칠 방법을 보인다.
 */
export default function NewConnection() {
  const c = useTheme();
  const cr = useCreateConnection();
  const [d, setD] = useState<ConnectionDraft>(emptyConnection);
  const [errors, setErrors] = useState<ConnectionErrors>({});

  const set = (field: ConnectionField | null, patch: Partial<ConnectionDraft>) => {
    setD((x) => ({ ...x, ...patch }));
    if (field) setErrors(({ [field]: _, ...rest }) => rest);
    cr.clearError();
  };
  const fieldError = (f: ConnectionField) => errors[f] ?? (cr.error?.field === f ? cr.error.text : null);

  async function add() {
    const v = validateConnection(d);
    setErrors(v.ok ? {} : v.errors);
    if (!v.ok) return;
    const r = await cr.create(v.input);
    if (r) router.replace({ pathname: '/connections/[id]', params: { id: String(r.connection.id), added: r.problem ?? 'ok' } });
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="연결 추가" />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
          <Text style={[text.small, { color: c.muted }]}>
            서비스의 설정이나 문서에서 MCP 서버 주소를 찾아 붙여 넣어요. 추가하면 그 서버에서 봇이 쓸 수 있는 도구 목록을 받아 와요.
          </Text>
          <TextField label={`이름 (${LIMITS.name}자까지)`} value={d.name} onChangeText={(name) => set('name', { name })} placeholder="예: 회사 GitHub" error={fieldError('name')} />
          <TextField label="MCP 서버 주소 (https)" value={d.url} onChangeText={(url) => set('url', { url })} placeholder="https://" {...PLAIN} keyboardType="url" error={fieldError('url')} />
          <View style={{ gap: space.sm }}>
            <Text style={[text.small, { color: c.muted }]}>인증</Text>
            <OptionRow label="없음" summary="주소만으로 열리는 서버예요. 서비스 로그인이 필요하면 추가한 뒤 로그인으로 연결해요." selected={!d.useToken} onPress={() => set(null, { useToken: false })} />
            <OptionRow label="토큰" summary="서비스에서 받은 API 키나 토큰을 헤더에 담아 보내요." selected={d.useToken} onPress={() => set(null, { useToken: true })} />
          </View>
          {d.useToken ? (
            <>
              <TextField label="헤더 이름" value={d.header} onChangeText={(header) => set('header', { header })} {...PLAIN} error={fieldError('header')} />
              <TextField label="토큰" value={d.token} onChangeText={(token) => set('token', { token })} secureTextEntry {...PLAIN} error={fieldError('token')} />
              <Text style={[text.small, { color: c.muted }]}>토큰은 서버에 암호화해 두고 다시 보여 주지 않아요. Authorization 헤더면 앞에 Bearer를 붙여 보내요.</Text>
            </>
          ) : null}
          <ErrorText message={cr.error && !cr.error.field ? cr.error.text : null} />
          <Button label="추가" onPress={add} loading={cr.busy} />
          {cr.busy ? <Text style={[text.small, { color: c.muted }]}>서버에 연결해 도구 목록을 받는 중이에요. 10초쯤 걸릴 수 있어요.</Text> : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
