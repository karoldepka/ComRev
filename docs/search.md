# Finding things in lists

Every long list, menu, picker and settings panel has a search box. What it finds is decided in one place
(`structable/utils/listSearch.ts`), so that all of them answer alike.

## What fits as typed

- [x] Menus and settings: every typed word starts a word of the entry's name, or of another word for it ("mo in" finds
      Move into, "remove" finds Delete).
- [x] Names (nodes, tables, columns): also when the name has the typed text anywhere ("ski" finds Kowalski).

## Typing mistakes

- [x] What fits as typed is all that shows. Only when nothing fits, a list shows the entries the fewest typing mistakes
      away: a letter missing, extra, wrong, or two swapped (Damerau–Levenshtein distance).
- [x] How many mistakes are forgiven grows with the word: none below 4 letters, one from 4, two from 8. None in a word
      with a digit: 2026 is not a mistyped 2025.
- [x] A word still being typed is forgiven too: "setitn" finds Settings.
- [x] Letters count without their accents: "zolc" finds Żółć.
- [x] The list says so ("Nothing matches “delte”. Closest:"), and the letters that were taken for the typed ones are
      marked where matches are.
- [x] Enter takes the first entry shown, as always. Creating what was typed stays offered below.
- [x] Every searchable list: action menus, settings, themes, keyboard shortcuts, nodes and classes in pickers, attributes
      of a new node, columns (hidden ones, of a pivot, a formula, a group), a board's layers, tables left open.
- [x] The search of everything (Ctrl+Alt+F): columns and nodes by name, also nodes that are not shown here (Enter opens
      them) and those of all tables. The server is asked for names with a piece of the typed word, of which up to 1000 in
      this table, or 200 in each of all tables, are compared (`structable/hooks/useClosestRows.ts`).
- [x] Offline too, among the nodes shown.
- [ ] In a table with more names like it than that, the closest ones come first from the server itself.

Exact on purpose: filters of a table and Find and replace. They decide which rows are kept or changed, so a near miss
would be a wrong answer there.
