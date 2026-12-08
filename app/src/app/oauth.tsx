import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useOAuthReturn } from '@/features/connections/hooks';
import { OAUTH_TEXT } from '@/features/connections/oauth';
import { space, text, useTheme } from '@/shared/ui/theme';
import { Button, ErrorText, ScreenHeader } from '@/shared/ui/ui';

/**
 * 로그인 결과 앱 링크(myagent://oauth?connection=&result=&handle=). 로그인 창 없이 앱이 열렸을 때(안드로이드에서 창을
 * 먼저 닫은 경우 등) 여기서 마치고 그 연결 화면으로 돌아간다. 연결을 모르면(시간이 지남) 결과만 보인다.
 */
export default function OAuthReturn() {
  const c = useTheme();
  const done = useOAuthReturn(useLocalSearchParams());
  useEffect(() => {
    if (!done || done.id === null) return;
    const params = { id: String(done.id), oauth: done.outcome, ...(done.problem ? { problem: done.problem } : {}) };
    router.dismissTo({ pathname: '/connections/[id]', params });
  }, [done]);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top', 'bottom']}>
      <ScreenHeader title="서비스 로그인" />
      <View style={{ padding: space.lg, gap: space.md }}>
        {done && done.id === null ? (
          <>
            <ErrorText message={OAUTH_TEXT[done.outcome]} />
            <Button label="연결 목록으로" variant="outline" onPress={() => router.dismissTo('/connections')} />
          </>
        ) : (
          <>
            <ActivityIndicator color={c.accent} />
            <Text style={[text.small, { color: c.muted, textAlign: 'center' }]}>로그인을 마치는 중이에요.</Text>
          </>
        )}
      </View>
    </SafeAreaView>
  );
}
