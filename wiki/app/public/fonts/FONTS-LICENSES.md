# Font licences shipped by the madarch wiki

Everything under `wiki/app/public/fonts/` is third-party font software,
redistributed under the SIL Open Font License, Version 1.1. This file lists
every shipped face, where it came from, and what madarch ships of it. The
licence texts are copied verbatim from the upstream repositories and sit
beside the faces they cover; they are not modified.

## Geist Variable (upright and italic)

- Upstream: [vercel/geist-font](https://github.com/vercel/geist-font), release
  [v1.10.0](https://github.com/vercel/geist-font/releases/tag/v1.10.0), asset
  `geist-font-v1.10.0.zip`, files `geist-font/Geist/webfonts/Geist[wght].woff2`
  and `geist-font/Geist/webfonts/Geist-Italic[wght].woff2` inside that asset.
- Shipped as: `public/fonts/GeistVariable.woff2` (sha-256 starts
  `67bf41ef6cef0fc7`) and `public/fonts/GeistVariable-Italic.woff2` (sha-256
  starts `8f9705d0a8cec531`).
- Format: WOFF2 variable font, axis `wght` 100-900. Covers latin, latin-ext
  and cyrillic, checked against the release files (code points U+0410, U+0430,
  U+0401 and U+0462 present).
- Licence: SIL Open Font License 1.1, upstream `geist-font/OFL.txt` in the
  same release, shipped verbatim as `public/fonts/Geist-OFL.txt`.

## Geist Mono Variable (upright and italic)

- Upstream: same release as above, files
  `geist-font/GeistMono/webfonts/GeistMono[wght].woff2` and
  `geist-font/GeistMono/webfonts/GeistMono-Italic[wght].woff2`.
- Shipped as: `public/fonts/GeistMonoVariable.woff2` (sha-256 starts
  `a3046bc79f889894`) and `public/fonts/GeistMonoVariable-Italic.woff2`
  (sha-256 starts `91c98ea1f2d6a313`).
- Format: WOFF2 variable font, axis `wght` 100-900, same Cyrillic coverage as
  the sans.
- Licence: SIL Open Font License 1.1, covered by the same
  `public/fonts/Geist-OFL.txt`.

## Source Serif 4 Variable (upright and italic)

- Upstream: [adobe-fonts/source-serif](https://github.com/adobe-fonts/source-serif),
  release [4.005R](https://github.com/adobe-fonts/source-serif/releases/tag/4.005R),
  asset `source-serif-4.005_WOFF2.zip`, files
  `source-serif-4.005_WOFF2/VAR/SourceSerif4Variable-Roman.otf.woff2` and
  `source-serif-4.005_WOFF2/VAR/SourceSerif4Variable-Italic.otf.woff2` inside
  that asset.
- Shipped as: `public/fonts/SourceSerif4Variable-Roman.woff2` (sha-256 starts
  `f146ee102dddcc5b`) and `public/fonts/SourceSerif4Variable-Italic.woff2`
  (sha-256 starts `da0aa4649d3a48d1`).
- Format: WOFF2 variable font, axes `wght` 200-900 and `opsz` 8-60. Covers
  latin, latin-ext and cyrillic, checked the same way (U+0410, U+0430, U+0401
  and U+0462 present).
- Licence: SIL Open Font License 1.1, upstream
  [`LICENSE.md`](https://github.com/adobe-fonts/source-serif/blob/4.005R/LICENSE.md),
  shipped verbatim as `public/fonts/SourceSerif-OFL.txt`.

## What madarch does not ship

- The static weights, display/subhead/caption variants and the TTF-based
  WOFF2 files from the two releases.
- No other face is modified: the files are byte-identical copies of the
  release artefacts.
