import { fetch as streamFetch } from 'expo/fetch';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, type GestureResponderEvent, type LayoutChangeEvent, Pressable, ScrollView, Text, View } from 'react-native';
import type { StreamFetch } from '@/features/chat/events';
import { API_URL } from '@/shared/api/client';
import { radius, space, text, useTheme } from '@/shared/ui/theme';
import { Button } from '@/shared/ui/ui';
import { handoffsApi, type ScreenFrame } from './api';
import { fitHeight, openScreen, screenEnd, screenGone, toRatio } from './input';

/** 끊긴 화면을 저절로 다시 여는 횟수(넘겨받기가 아직 조작 중일 때만) */
const MAX_RECONNECTS = 3;

/** 누른 점(누른 요소 기준). 웹은 locationX가 없을 수 있어 offsetX를 쓴다. */
function pointOf(e: GestureResponderEvent): { x: number; y: number } {
  const n = e.nativeEvent as GestureResponderEvent['nativeEvent'] & { offsetX?: number; offsetY?: number };
  return { x: n.locationX ?? n.offsetX ?? 0, y: n.locationY ?? n.offsetY ?? 0 };
}

/**
 * 넘겨받기 화면: 서버가 보내는 프레임(JPEG)을 폰 폭에 맞춰 보이고, 누른 점을 페이지 비율로 바꿔 onTap에 넘긴다.
 * 프레임은 자주 바뀌므로 상태를 이 컴포넌트에만 둬서 프레임마다 화면 전체가 다시 그려지지 않게 한다.
 * open이 false가 되면(화면을 떠남, 앱이 백그라운드로 감, 조작이 끝남) 연결을 닫는다.
 */
export const LiveScreen = memo(function LiveScreen(props: {
  id: number;
  token: string;
  open: boolean;
  maxHeight: number;
  onTap: (ratio: { x: number; y: number }) => void;
  onEnd: (handoff: unknown) => void;
  /** 조작이 이미 끝나 화면을 열 수 없을 때(404·409). 상태를 다시 읽는다. */
  onGone: () => void;
  /** 새 프레임을 받는 중인지. 끊기거나 다른 화면에서 열려 멈추면 false(상위 화면이 글·키·스크롤 입력도 막는다). */
  onLive: (live: boolean) => void;
}) {
  const { id, token, open, maxHeight, onTap, onEnd, onGone, onLive } = props;
  const c = useTheme();
  const [frame, setFrame] = useState<ScreenFrame | null>(null);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState(false);
  const [lost, setLost] = useState(false);
  /** 같은 요청을 다른 화면에서 열어 이 화면의 스트림이 끝났다. */
  const [elsewhere, setElsewhere] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const tries = useRef(0);

  // 화면을 다시 열면(돌아옴, 앱이 앞으로 옴) 다시 연결 횟수를 새로 센다.
  useEffect(() => {
    if (open) tries.current = 0;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setLost(false);
    setElsewhere(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = openScreen({
      url: `${API_URL}${handoffsApi.screenPath(id)}`,
      token,
      fetch: streamFetch as unknown as StreamFetch,
      frame: (f) => {
        tries.current = 0;
        setFrame(f);
        onLive(true);
      },
      end: (h) => {
        // 끊긴 뒤의 멈춘 화면은 누르지 못하게 지운다(새 페이지의 같은 자리를 누르게 되지 않게).
        setFrame(null);
        onLive(false);
        if (screenEnd(h) === 'elsewhere') setElsewhere(true);
        onEnd(h);
      },
      drop: (status) => {
        setFrame(null);
        onLive(false);
        // 조작이 이미 끝났으면 다시 열지 않고 끝난 상태를 읽어 온다.
        if (screenGone(status)) return onGone();
        // 잠깐 끊겼으면 1초 뒤 다시 연다. 여러 번 실패하면 다시 연결 버튼을 보인다.
        if (tries.current >= MAX_RECONNECTS) return setLost(true);
        tries.current += 1;
        timer = setTimeout(() => setAttempt((n) => n + 1), 1000);
      },
    });
    return () => {
      if (timer) clearTimeout(timer);
      stop();
      onLive(false);
    };
  }, [open, id, token, onEnd, onGone, onLive, attempt]);

  const onLayout = useCallback((e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width), []);
  const shownWidth = zoom ? width * 2 : width;
  const height = fitHeight(shownWidth, frame, zoom ? Number.POSITIVE_INFINITY : maxHeight);
  const press = useCallback(
    (e: GestureResponderEvent) => {
      if (!frame) return;
      const r = toRatio(pointOf(e), { width: shownWidth, height }, frame);
      if (r) onTap(r);
    },
    [frame, shownWidth, height, onTap],
  );

  const image = (
    <Pressable accessibilityRole="image" accessibilityLabel="봇 브라우저 화면. 누르면 그 자리를 눌러요" accessibilityHint="화면을 누르면 같은 위치를 눌러요" onPress={press}>
      <View pointerEvents="none" style={{ width: shownWidth, height }}>
        {frame ? (
          <Image source={{ uri: `data:image/jpeg;base64,${frame.data}` }} style={{ width: shownWidth, height }} resizeMode="contain" fadeDuration={0} />
        ) : (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.sm }}>
            {elsewhere || lost ? null : <ActivityIndicator color={c.accent} />}
            <Text style={[text.small, { color: c.muted }]}>{elsewhere ? '다른 화면에서 열었어요' : lost ? '화면이 끊겼어요' : '화면을 받는 중이에요'}</Text>
          </View>
        )}
      </View>
    </Pressable>
  );

  return (
    <View style={{ gap: space.sm }}>
      <View onLayout={onLayout} style={{ borderWidth: 1, borderColor: c.line, borderRadius: radius.control, overflow: 'hidden', backgroundColor: c.surface }}>
        {width > 0 ? (
          zoom ? (
            <ScrollView horizontal style={{ maxHeight }} nestedScrollEnabled>
              <ScrollView style={{ maxHeight }} nestedScrollEnabled>
                {image}
              </ScrollView>
            </ScrollView>
          ) : (
            image
          )
        ) : null}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <Text style={[text.small, { color: lost || elsewhere ? c.danger : c.muted, flex: 1 }]}>
          {elsewhere ? '다른 기기나 화면에서 이 요청을 열어 여기서는 멈췄어요.' : lost ? '화면 연결이 끊겼어요.' : zoom ? '크게 보는 중이에요. 밀어서 옮기고 눌러요.' : '화면을 누르면 그 자리를 눌러요.'}
        </Text>
        {lost || elsewhere ? (
          <Button label="다시 연결" variant="outline" onPress={() => ((tries.current = 0), setAttempt((n) => n + 1))} />
        ) : (
          <Button label={zoom ? '맞춰 보기' : '크게 보기'} variant="outline" onPress={() => setZoom((z) => !z)} />
        )}
      </View>
    </View>
  );
});
