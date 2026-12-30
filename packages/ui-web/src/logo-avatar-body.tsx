import {
  LOGO_BLUSH_PATH,
  LOGO_BODY_PATH,
  LOGO_GLOSS_PATH,
  LOGO_TOP_PATH,
  LOGO_AVATAR_PAINT as paint,
} from "@rakazo/core";
import { memo } from "react";

/** 말랑이의 몸. 눈과 입은 움직이거나 바뀌므로 LogoAvatar가 그린다. */
export const LogoAvatarBody = memo(function LogoAvatarBody({ id }: { id: string }) {
  return (
    <g className="logo-avatar-art">
      <defs>
        <linearGradient id={`body-fill-${id}`} x1="0" y1="0" x2=".25" y2="1">
          <stop stopColor={paint.light} />
          <stop offset=".55" stopColor={paint.mid} />
          <stop offset="1" stopColor={paint.edge} />
        </linearGradient>
      </defs>
      <path d={LOGO_BODY_PATH} fill={`url(#body-fill-${id})`} />
      <path d={LOGO_TOP_PATH} fill={paint.top} />
      <path
        d={LOGO_GLOSS_PATH}
        fill="none"
        stroke={paint.gloss}
        strokeOpacity={paint.glossOpacity}
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path d={LOGO_BLUSH_PATH} fill={paint.blush} fillOpacity={paint.blushOpacity} />
    </g>
  );
});
