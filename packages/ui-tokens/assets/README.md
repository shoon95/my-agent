# App icon source

`Rakazo.icon` is the shared editable source for macOS and iOS. Open it in Apple's
Icon Composer with Xcode 26 or newer. The foreground is the 두부 character on a
plain pale blue background.

The character is drawn from the same paths as the bot avatar
(`packages/core/src/avatars/logo-avatar-art.ts`). After changing it, run these in order:

1. `pnpm --filter @rakazo/ui-tokens draw:tofu` draws the icon source and the alternate icons.
2. `pnpm --filter @rakazo/ui-tokens export:brand`
3. `pnpm --filter @rakazo/ui-tokens export:app-icons`

macOS packaging compiles the source into a Tahoe asset catalog and generates the
legacy ICNS fallback. Expo copies the same source into the iOS project.

The platform exports are:

- `apps/desktop/assets/icon-macos.png`: 1024-pixel macOS export written by
  `export:app-icons`, including Dock margins for development launches.
- `apps/mobile/assets/icon.png`: opaque 1024-pixel square for the generic/legacy icon,
  with no rounded mask or Dock margins.
- `apps/mobile/assets/adaptive-icon.png`: transparent 1024-pixel Android foreground;
  the whole character stays inside the launcher's safe area.
- `apps/mobile/assets/icon-background.png`: opaque Android background in the
  same pale blue.
- `apps/mobile/assets/monochrome-icon.png`: matching Android alpha silhouette with
  transparent eyes for themed launchers.

Refresh platform exports after changing the source. Android supplies its own mask;
never bake Mac corners, a rim, or an outer shadow into adaptive layers.

Run `pnpm --filter @rakazo/ui-tokens export:brand` to refresh the web and marketing
favicons, install icons, marketing mark, Windows/Linux icons, mobile splash, and
mobile web favicon. These use the same character and pale blue
background, a rounded mask for small browser marks, and transparent splash padding.
The notification export uses the Android monochrome silhouette so its eyes remain
transparent. Apple Icon Composer and Android launcher exports remain separate
because their system masks and safe areas differ.

After exporting, run `pnpm exec tsx apps/www/src/marketing/scripts/render-og.mjs` to refresh the
marketing page social cards; set `CHROME_PATH` to a headless Chrome executable when
it is not available at the script's default location.

## Alternate app icons

`app-icons/` holds the 512-pixel opaque squares people can pick as the app's icon in settings,
named by their id in `APP_ICONS` (`packages/contracts/src/clients/app-icons.ts`). The default is
the primary icon above. Run `pnpm --filter @rakazo/ui-tokens export:app-icons` after adding or
changing one: it writes the desktop Dock and taskbar files, the 180-pixel mobile images the iOS
build resizes into its alternate icon sets, and the web picker thumbnails.

## Animated vector avatars

The default bot avatar uses the SVG paths in the shared `logo-avatar-art.ts` definition,
which the icons above are also drawn from. No raster image is embedded or loaded by the
vector renderer.
