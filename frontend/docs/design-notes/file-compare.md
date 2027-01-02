# Comparing two files

The side-by-side comparison of any two files.

In every build, any two files compare side by side, in any
pane, folder or connection (`file-actions/compare/`, bucket versioning R1). `CompareSelection` (root)
remembers the file "Select for compare" chose; "Compare with 'name'" then shows on any other file in
the item menu of both views and the viewer's header, and the toolbar's Compare opens two selected
files, the older on the left (`pairSelected`; the row the menu opened on goes right when a date is
missing). Both views and the item menu reach it through `ActionsService.compare` (`FileCompareService`:
the toolbar's offer, kept per selection, and the window). `FileDiffComponent` wraps `ngx-monaco-diff-editor`,
read-only. Rules that are load-bearing:

- **Each side is read whole or not at all** (`readSide`): under the editor's 5 MiB guard, an unknown
  size read up to guard + 1 bytes, a lone `.gz`/`.zst` through `viewAs`, outside the zone. A partial
  side would diff as deleted lines.
- **"Identical" only from bytes read on both sides** (`cardVerdict`). Never compare checksums: an S3
  ETag, a GitHub blob SHA and a Drive checksum mean different things. Only two stored sizes that
  differ say "Contents differ" unread, and not one the read disproved (`listedSizeWrong`, an LFS
  pointer's). Two texts whose bytes differ where Monaco shows no change say why (`bytesNote`: an
  encoding, or line endings, which Monaco does not compare), never "No differences". A side is
  read through `readFile`, or its download where `readFile` is refused or `reencoded` (GitHub).
- **The wrapper gets one empty placeholder model for both sides, and never another**: a new model
  or options object makes it rebuild the editor, inside the zone, from the options it started
  with. The texts go on the editor through `setModel` outside the zone (`applyModels`), which is
  also what keeps the diff worker's replies out of it; toolbar choices go through `updateOptions`
  and into the options object in place.
- **Colours**: a changed hunk is repainted blue, side by side only, by a whole-line decoration
  (`sv-diff-changed-line`) and `:has()` rules that take Monaco's own tint off those lines; a line
  the hunk only adds or removes, with nothing opposite it, keeps Monaco's tint (`wholeLinesOnOneSide`).
  Monaco's diff colours in `sv-light` and `sv-dark` (`monaco-theme.ts`) are the added (deep green)
  and removed (red) lines and all of unified. Every line of a change also has a solid bar of its
  colour in the gutter (`sv-diff-bar-*`, the `*Bar` colours), the difference stepped to a wider primary one. `DIFF_COLOURS` holds both, **translucent**: Monaco draws decorations over the
  selection, and an opaque tint hid it.
- **Keys are read on the document, outside the zone, while the window is topmost** (Esc, Alt+F5,
  Shift+Alt+F5), so they work wherever the focus is and cost no pass for any other key.
- **Each side carries an optional `versionId`**; `readSide` reads it only through a scope that names that
  version (`atVersion`), never the current file under its name.
- **Embedded, the diff has no header and leaves Esc alone** (`FileDiffData.embedded`): the viewer's
  History bar and Version history's Changes host it, name the sides themselves, and own Esc. It is the
  same component, so it runs in the same worker on every target; `layout` opens it unified where it
  is narrow.
