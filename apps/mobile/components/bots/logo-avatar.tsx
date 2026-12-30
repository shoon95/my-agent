import type { AvatarMotionMode, AvatarPoke, LogoAvatarActivity } from "@rakazo/core";
import {
  avatarPokeFrame,
  LOGO_AVATAR_BODY_Y,
  LOGO_AVATAR_EYES,
  LOGO_AVATAR_VIEWBOX,
  LOGO_BLUSH_PATH,
  LOGO_BODY_PATH,
  LOGO_GLOSS_PATH,
  LOGO_TOP_PATH,
  logoAvatarFrame,
  logoAvatarMouth,
  logoAvatarPlate,
  logoAvatarTraits,
  LOGO_AVATAR_PAINT as paint,
} from "@rakazo/core";
import type { ReactNode } from "react";
import { useEffect, useId, useMemo } from "react";
import { Pressable } from "react-native";
import Animated, {
  cancelAnimation,
  useAnimatedProps,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
} from "react-native-reanimated";
import Svg, {
  ClipPath,
  Defs,
  Ellipse,
  G,
  LinearGradient,
  Path,
  Rect,
  Stop,
} from "react-native-svg";
import { useAvatarOnScreen, usePoke } from "../../lib/bots/avatar-life";
import { useLogoAvatarClock } from "../../lib/bots/logo-avatar-clock";
import { useMobileTokens } from "../../lib/native/native";

const AnimatedG = Animated.createAnimatedComponent(G);
const AnimatedEllipse = Animated.createAnimatedComponent(Ellipse);
const AnimatedPath = Animated.createAnimatedComponent(Path);
const AnimatedRect = Animated.createAnimatedComponent(Rect);

/** Native SVG renderer: paths/gradients only, driven by shared deterministic motion. */
export function LogoAvatar({
  color,
  identity,
  size,
  activity,
  motion,
  pokeable = false,
}: {
  color: string;
  identity?: string;
  size: number;
  activity: LogoAvatarActivity;
  motion: AvatarMotionMode;
  pokeable?: boolean;
}) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const tokens = useMobileTokens();
  const traits = useMemo(
    () => logoAvatarTraits(identity || color || "default", color),
    [identity, color],
  );
  const reduced = useReducedMotion();
  const onScreen = useAvatarOnScreen();
  const canMove = size >= 24 && motion !== "static" && (motion !== "lazy" || activity !== "idle");
  const milliseconds = useLogoAvatarClock(canMove && onScreen && !reduced);
  const frame = useDerivedValue(() =>
    logoAvatarFrame(activity, traits, milliseconds.value, reduced || !canMove),
  );
  // SVG's native host consumes six-value matrices; no JS transform extraction per frame.
  const body = useAnimatedProps(() => ({
    opacity: 1,
    matrix: [
      frame.value.bodyScale,
      0,
      0,
      frame.value.bodyScale,
      50 * (1 - frame.value.bodyScale),
      frame.value.bodyY + 84 * (1 - frame.value.bodyScale),
    ],
  }));
  const eyes = LOGO_AVATAR_EYES;
  const eyeProps = (cx: number) => () => {
    "worklet";
    return {
      cx: cx + frame.value.eyeX,
      cy: eyes.cy + LOGO_AVATAR_BODY_Y + frame.value.eyeY,
      ry: (eyes.height / 2) * frame.value.lid * frame.value.blink,
    };
  };
  const glintProps = (cx: number) => () => {
    "worklet";
    const open = frame.value.lid * frame.value.blink;
    return {
      cx: cx + 1.5 + frame.value.eyeX,
      cy: eyes.cy + LOGO_AVATAR_BODY_Y + frame.value.eyeY - 2.2 * open,
      ry: 1.5 * open,
    };
  };
  const leftGlint = useAnimatedProps(glintProps(eyes.leftCx));
  const rightGlint = useAnimatedProps(glintProps(eyes.rightCx));
  const leftEye = useAnimatedProps(eyeProps(eyes.leftCx));
  const rightEye = useAnimatedProps(eyeProps(eyes.rightCx));
  // 입은 눈을 따라 움직여, 책이나 화면을 볼 때 얼굴이 함께 돌아간다.
  const mouth = useAnimatedProps(() => ({
    opacity: 1,
    matrix: [1, 0, 0, 1, frame.value.eyeX, frame.value.eyeY],
  }));
  const page = useAnimatedProps(() => ({
    opacity: 1,
    matrix: [1, 0, 0, 1, frame.value.pageX, frame.value.pageY],
  }));
  const keyLeft = useAnimatedProps(() => ({
    opacity: frame.value.keyLeft,
    matrix: [1, 0, 0, 1, 0, frame.value.keyLeftY],
  }));
  const keyRight = useAnimatedProps(() => ({
    opacity: frame.value.keyRight,
    matrix: [1, 0, 0, 1, 0, frame.value.keyRightY],
  }));
  const pointer = useAnimatedProps(() => ({
    opacity: 1,
    matrix: [1, 0, 0, 1, frame.value.pointerX, frame.value.pointerY],
  }));
  const selection = useAnimatedProps(() => ({ opacity: frame.value.selection }));
  const stroke = Math.max(2.4, 100 / Math.max(1, size));
  const compact = size <= 38;
  const artwork = (
    <Svg width={size} height={size} viewBox={LOGO_AVATAR_VIEWBOX} accessible={false}>
      <Defs>
        <ClipPath id={`plate-${id}`}>
          <Rect width={100} height={100} rx={23} />
        </ClipPath>
        <LinearGradient id={`fill-${id}`} x1="0" y1="0" x2=".25" y2="1">
          <Stop stopColor={paint.light} />
          <Stop offset=".55" stopColor={paint.mid} />
          <Stop offset="1" stopColor={paint.edge} />
        </LinearGradient>
        <ClipPath id={`pages-${id}`}>
          <Path d="M26 79Q37 75 47 80V91Q37 87 26 91ZM53 80Q63 75 74 79V91Q63 87 53 91Z" />
        </ClipPath>
        <ClipPath id={`keys-${id}`}>
          <Rect x={26} y={78} width={48} height={16} rx={1} />
        </ClipPath>
        <ClipPath id={`screen-${id}`}>
          <Rect x={25} y={74.5} width={50} height={20} rx={1} />
        </ClipPath>
      </Defs>
      <G clipPath={`url(#plate-${id})`}>
        <Rect width={100} height={100} rx={23} fill={logoAvatarPlate(traits.color)} />
        <AnimatedG animatedProps={body}>
          <G transform={`translate(0 ${LOGO_AVATAR_BODY_Y})`}>
            <Path d={LOGO_BODY_PATH} fill={`url(#fill-${id})`} />
            <Path d={LOGO_TOP_PATH} fill={paint.top} />
            <Path
              d={LOGO_GLOSS_PATH}
              fill="none"
              stroke={paint.gloss}
              strokeOpacity={paint.glossOpacity}
              strokeWidth={3}
              strokeLinecap="round"
            />
            <Path d={LOGO_BLUSH_PATH} fill={paint.blush} fillOpacity={paint.blushOpacity} />
            <AnimatedPath
              animatedProps={mouth}
              d={logoAvatarMouth(activity)}
              fill="none"
              stroke={paint.ink}
              strokeWidth={2}
              strokeLinecap="round"
            />
          </G>
          <AnimatedEllipse animatedProps={leftEye} rx={eyes.width / 2} fill={paint.ink} />
          <AnimatedEllipse animatedProps={rightEye} rx={eyes.width / 2} fill={paint.ink} />
          <AnimatedEllipse animatedProps={leftGlint} rx={1.5} fill={paint.gloss} />
          <AnimatedEllipse animatedProps={rightGlint} rx={1.5} fill={paint.gloss} />
          {size >= 24 ? (
            <G
              fill="none"
              stroke={tokens.foreground}
              strokeWidth={stroke}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              {activity === "reading" ? (
                <>
                  <Path
                    d="M22 76Q36 71 50 77Q64 71 78 76V96Q64 91 50 97Q36 91 22 96Z"
                    fill={tokens.background}
                  />
                  <Path d="M50 77V97" />
                  <G clipPath={`url(#pages-${id})`}>
                    <Path d="M28 84H43M57 84H72" opacity=".8" />
                    {!compact ? <AnimatedPath animatedProps={page} d="M27 81.5H36" /> : null}
                  </G>
                </>
              ) : null}
              {activity === "writing" ? (
                <>
                  <Rect x={22} y={75} width={56} height={22} rx={3} fill={tokens.background} />
                  <G clipPath={`url(#keys-${id})`}>
                    <AnimatedPath animatedProps={keyLeft} d="M29 82H35M40 82H46" />
                    <AnimatedPath animatedProps={keyRight} d="M54 82H60M65 82H71" />
                    <Path d="M36 90H64" opacity=".85" />
                  </G>
                </>
              ) : null}
              {activity === "computer" ? (
                <>
                  <Rect x={22} y={72} width={56} height={24} rx={3} fill={tokens.background} />
                  {!compact ? <Path d="M47 96V98M39 98H61" /> : null}
                  <G clipPath={`url(#screen-${id})`}>
                    {!compact ? (
                      <AnimatedRect
                        animatedProps={selection}
                        x={53}
                        y={80}
                        width={16}
                        height={11}
                        rx={1}
                      />
                    ) : null}
                    <G transform="translate(31 75)">
                      <AnimatedG animatedProps={pointer}>
                        <Path
                          d="M0 0V14L3.5 10.5L8 16L11 14L7 8.5L14 7Z"
                          fill={tokens.foreground}
                          stroke="none"
                        />
                      </AnimatedG>
                    </G>
                  </G>
                </>
              ) : null}
            </G>
          ) : null}
        </AnimatedG>
      </G>
      <Rect width={100} height={100} rx={23} fill="none" stroke={tokens.border} strokeWidth={1} />
    </Svg>
  );
  return pokeable ? (
    <PokeableLogoAvatar enabled={canMove && onScreen && !reduced} size={size}>
      {artwork}
    </PokeableLogoAvatar>
  ) : (
    artwork
  );
}

/** Reuse the existing tap clips without allocating a second continuous clock. */
function PokeableLogoAvatar({
  enabled,
  size,
  children,
}: {
  enabled: boolean;
  size: number;
  children: ReactNode;
}) {
  const poke = useSharedValue<AvatarPoke | null>(null);
  const pokeProgress = useSharedValue(1);
  const play = usePoke({ poke, pokeProgress }, enabled);
  const style = useAnimatedStyle(() => {
    const extra = poke.value ? avatarPokeFrame(poke.value, pokeProgress.value) : null;
    return {
      transform: [
        { translateY: (extra?.translateY ?? 0) * size },
        { rotate: `${extra?.rotate ?? 0}deg` },
        { scaleY: extra?.scaleY ?? 1 },
      ],
    };
  });
  useEffect(() => {
    if (!enabled) {
      cancelAnimation(pokeProgress);
      poke.value = null;
      pokeProgress.value = 1;
    }
    return () => cancelAnimation(pokeProgress);
  }, [enabled, poke, pokeProgress]);
  // Like the original avatar, this is a visual toy rather than an accessible action.
  return (
    <Pressable accessible={false} onPress={play}>
      <Animated.View style={style}>{children}</Animated.View>
    </Pressable>
  );
}
