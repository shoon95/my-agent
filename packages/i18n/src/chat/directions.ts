import { t } from "@lingui/core/macro";
import type { Directions } from "@rakazo/contracts";

/** 길찾기 단추에서 목적지 이름 아래에 적는 줄. */
export function directionsLines({ from, by }: Directions): string[] {
  const label =
    by === "transit"
      ? t`Public transit directions`
      : by === "driving"
        ? t`Driving directions`
        : t`Walking directions`;
  return from ? [t`Start: ${from}`, label] : [label];
}
