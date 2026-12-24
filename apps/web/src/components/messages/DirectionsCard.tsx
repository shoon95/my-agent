import type { Directions } from "@rakazo/contracts";
import { webDirectionsUrl } from "@rakazo/core";
import { directionsLines } from "@rakazo/i18n/directions";
import { MapPin } from "lucide-react";

/** 길찾기 단추. 주소를 앱이 만들므로 다른 링크처럼 열어도 되는지 묻지 않는다. */
export function DirectionsCard({ directions }: { directions: Directions }) {
  return (
    <a
      href={webDirectionsUrl(directions)}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="directions-card"
      className="flex w-fit max-w-full items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 text-body text-foreground no-underline hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <MapPin aria-hidden size={20} className="shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-col items-start">
        <span className="font-medium wrap-anywhere" dir="auto">
          {directions.destination}
        </span>
        {directionsLines(directions).map((line) => (
          <span key={line} className="wrap-anywhere text-muted-foreground">
            {line}
          </span>
        ))}
      </span>
    </a>
  );
}
