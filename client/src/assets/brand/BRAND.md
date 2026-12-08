# IsokoHub brand assets

| File | Use |
|---|---|
| `isokohub-logo-light.svg` | Primary horizontal logo on white or light backgrounds (navy icon, navy wordmark) |
| `isokohub-logo-dark.svg` | Horizontal logo on navy or dark backgrounds (white icon, white wordmark) |
| `isokohub-icon.svg` | Icon only: app icon, avatars, social images |
| `../../../public/favicon.svg` | Browser favicon. Heavier strokes and three awning scallops so it reads at 16–32px |

In the app, use the `Logo.vue` component (`src/components/ui/Logo.vue`) rather than these files:

- `<Logo />`: navy on light pages; switches to the dark-background version in dark mode
- `<Logo light />`: always the dark-background version (e.g. the vendor sidebar)
- `<Logo compact />`: icon only

## Colours

| Name | Hex | Role |
|---|---|---|
| Deep navy | `#193B50` | Primary brand colour: logo, wordmark |
| Teal | `#159B83` | Secondary / accent |
| Warm orange | `#F4A340` | Highlight accent |
| White | `#FFFFFF` | Icon line work, text on navy |

The logo itself uses only navy and white. Do not add gradients, shadows or effects to it.

## Typography

Wordmark: Plus Jakarta Sans, ExtraBold (800), letter spacing −2%.

The wordmark in the standalone SVGs is live text. It renders correctly where Plus Jakarta Sans is available and falls back to Segoe UI / system sans elsewhere. For print or external design tools, convert the text to outlines first.
