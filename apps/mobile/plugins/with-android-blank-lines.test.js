import { expect, it } from "vitest";
import { drawBlankLinesAsMeasured } from "./with-android-blank-lines.js";

it("draws blank lines at the measured height in every text field", () => {
  const theme = { $: { name: "AppTheme" }, item: [{ $: { name: "colorPrimary" }, _: "#fff" }] };
  const splash = { $: { name: "Theme.App.SplashScreen" }, item: [] };
  const styles = drawBlankLinesAsMeasured({ resources: { style: [theme, splash] } });

  expect(styles.resources.style).toEqual([
    {
      $: { name: "AppTheme" },
      item: [
        { $: { name: "colorPrimary" }, _: "#fff" },
        {
          $: {
            name: "android:useLocalePreferredLineHeightForMinimum",
            // 이 이름을 모르는 옛 안드로이드도 지원한다.
            "tools:targetApi": "35",
          },
          _: "false",
        },
      ],
    },
    splash,
  ]);
});
