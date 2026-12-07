import { useColorScheme } from 'react-native';

const light = {
  bg: '#FAF8F5',
  surface: '#FFFFFF',
  ink: '#1C1A17',
  muted: '#6B655D',
  line: '#E8E2D9',
  accent: '#2F6B5A',
  onAccent: '#FFFFFF',
  bubbleBot: '#F1ECE4',
  danger: '#B3402E',
  /** 비서 얼굴(색 원) 위 글자. AVATAR_COLORS는 모두 어두운 색이라 라이트·다크 모두 흰색 */
  onAvatar: '#FFFFFF',
};

const dark: typeof light = {
  bg: '#141311',
  surface: '#1E1C19',
  ink: '#F2EEE8',
  muted: '#A39C92',
  line: '#2E2B27',
  accent: '#6FB39C',
  onAccent: '#0F1F1A',
  bubbleBot: '#262420',
  danger: '#E4806D',
  onAvatar: '#FFFFFF',
};

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radius = { control: 12, bubble: 18, card: 14 } as const;
export const text = {
  title: { fontSize: 26, fontWeight: '700' as const, lineHeight: 32 },
  heading: { fontSize: 17, fontWeight: '600' as const, lineHeight: 22 },
  body: { fontSize: 16, fontWeight: '400' as const, lineHeight: 23 },
  small: { fontSize: 13, fontWeight: '400' as const, lineHeight: 18 },
};

/** 비서 얼굴 색 선택지(라이트·다크 모두 흰 글자가 읽히는 색) */
export const AVATAR_COLORS = ['#2F6B5A', '#3D5A80', '#8A4F7D', '#B5652E', '#5B6B2F', '#4A4A4A'] as const;

export type Colors = typeof light;

export function useTheme(): Colors {
  return useColorScheme() === 'dark' ? dark : light;
}
