# Fonts

All three files are served by the site itself. Nothing is loaded from a font service.

| File | Made from | Used for |
| --- | --- | --- |
| `deploy-sans-shout.woff2` | Mona Sans, width 125, weight 900 | The few words that shout: TAP!, team names |
| `deploy-sans-text.woff2` | Mona Sans, width 100, weights 500 to 800 | Instructions, buttons, headlines |
| `deploy-mono.woff2` | Martian Mono, width 80, weights 500 to 800 | Error lines, statuses, counters |

Both originals are published under the SIL Open Font License 1.1. The licence texts are next to this file.

These are modified versions: each was cut down to one width and to the characters the show uses (basic Latin letters, digits and punctuation), which brings the three files to about 43 KB in total. Mona Sans reserves the name “Mona” for unmodified copies, so the modified files carry the family names Deploy Sans, Deploy Sans Shout and Deploy Mono instead.

Characters outside that set, such as accented letters or the arrow in one of the bug messages, are drawn by the phone’s own fonts.

## Rebuilding

The originals came from the npm packages `@fontsource-variable/mona-sans` and `@fontsource-variable/martian-mono` (version 5.3.0), files `*-latin-wdth-normal.woff2`. With [fontTools](https://github.com/fonttools/fonttools) and `brotli` installed:

```bash
fonttools varLib.instancer mona-sans-latin-wdth-normal.woff2 wdth=125 wght=900 -o shout.ttf
fonttools varLib.instancer mona-sans-latin-wdth-normal.woff2 wdth=100 wght=500:800 -o text.ttf
fonttools varLib.instancer martian-mono-latin-wdth-normal.woff2 wdth=80 wght=500:800 -o mono.ttf
```

Then rename each family in its `name` table (IDs 1, 3, 4, 6, 16, 17, 25) and subset:

```bash
pyftsubset shout.ttf --flavor=woff2 --no-hinting --desubroutinize \
  --unicodes="U+0020-007E,U+00A0,U+00B7,U+00D7,U+2013,U+2014,U+2018,U+2019,U+201C,U+201D,U+2022,U+2026,U+2191,U+2193" \
  --layout-features='kern,liga,calt,ccmp,locl,tnum,rvrn' --name-IDs='0,1,2,3,4,5,6,13,14,16,17,25'
```
