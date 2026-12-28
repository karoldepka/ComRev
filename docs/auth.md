

first we will focus on read authorization.
it should be possible to share a table as for public viewing


There should be the following write authorizations:
* no write access
* comment (but not adding notes)
* adding notes to cells
* edit
* edit + can share to others for viewing
* edit + can share to others for <<level>>
* admin - 
* owner

which of those levels should be able to unshare / de-admin / de-owner ?

---

# Design

`- [x]` = live and covered by a test, `- [ ]` = not yet. Add a `- [ ]` line anywhere to ask for something.

In work now: the boxes left below — the **Private** mark, sharing a specific column (and the intersection of row
and column grants), signed file addresses, and the smaller app items (board comments
open at Comment; no component test yet). The server rules of sections 3 and 4 are on.

## 1. Who may unshare, de-admin, de-owner

One rule: **you can give and take away only levels below your own.** Owners are the exception: they can also make and
remove owners.

| Level | May share up to | May take away |
|---|---|---|
| View, Comment, Add notes, Edit | nothing | nothing |
| Edit + share for viewing | View | what they gave themselves |
| Edit + share up to a level | that level, at most Edit | what they gave themselves |
| Admin | Edit + share | anything below Admin, whoever gave it |
| Owner | Owner | anything, other owners too |

- [x] The levels in this order: View, Comment (without adding notes), Add notes, Edit, Admin, Owner.
- [x] Edit + share for viewing, and Edit + share up to a level. (A second field of the grant, `share_up_to`, so no
      extra levels are needed.)
- [x] Unshare: whoever shared it, any admin, any owner.
- [x] De-admin: owners only, so one admin can't lock the others out.
- [x] De-owner: another owner. The last owner can't be removed, and can't leave before someone else is an owner.
- [x] Everyone may give up their own access.
- [x] *Anyone with the link* is set by admins and owners only, and gives Edit at most. Someone who may share for viewing
      can invite people, but can't make a table public.
- [x] When someone loses access, the people they invited keep theirs. The dialog names them and offers to remove them
      too.

## 2. What people experience

- [x] **Private unless shared.** A new table is seen only by who made it.
- [x] **One place to share:** the Share dialog of a table or a node. People by email, each with a level, and *Anyone
      with the link*.
- [x] Specific-row sharing: open the Share dialog for a row and grant access to that row and everything under it.
      Granting access to a row does not grant the rest of the table.
- [ ] Specific-column sharing: open the Share dialog for a column or sub-column and grant access to that node and its
      sub-columns. Granting access to a column does not grant unrelated columns or rows. The shared view includes the
      row header/name as needed to identify each value, but it is not a grant to edit or read other cells.
- [ ] A person can receive several independent grants: only the rows and columns in the intersection of those grants are
      returned. Giving a row and a column should reveal only the cells at those row-and-column coordinates.
- [x] Before a table goes public, the dialog says what becomes visible: how many nodes, which columns (hidden ones too),
      which tables under it. The same preview is shown when what anyone with the link may do is raised.
- [x] **A public link opens the table at once**, without an account or a sign-in screen.
- [x] **View only looks like view only:** nothing on screen offers a change. Sorting, filters, search, folding, zoom,
      column widths, the slideshow and copying all work, and stay on the visitor's device.
- [x] **Public is marked:** a globe next to the table's name, for everyone who can edit it.
- [x] **Not shared looks like not there:** "This table is private, or the link is wrong", with *Sign in*.
- [x] **Losing access works at once:** the table closes with a message and its offline copy is deleted from that device.
      Changes not sent yet are kept and shown as refused. A table closed while the device was off goes when it is back.
- [ ] The same for one node of a table that stays open: its copy in the table's saved pages goes at once, not only when
      they are read again.
- [x] Whiteboards are shared like tables: open for viewing they are drawn, without tools to change them.
- [ ] Who may comment on a board can comment on what is drawn on it.

## 3. Who may read what

You may read a node when it isn't private and one of these is true, or when you are named on it:

1. it, or a node above it in the tree, is shared with you;
2. a table that shows it is shared with you.

A table shows every item of its classes. So sharing the table "Tasks" shares all tasks, also those that sit under a node
of another table. That is why the dialog counts them first, and why there is a private mark.

Reading a table is also a read of its schema, not only its rows:

- the table itself and the user's view of it must be readable;
- every displayed class must be readable, as must the class it belongs to and the classes on ancestors;
- every displayed column or attribute must be readable, including group columns and sub-columns;
- each returned row and each returned cell is readable by its own grant, private mark, class and ancestors.

An unreadable class or column is not sent in the table answer. A row from an unreadable class is omitted; its private
children and private cells stay omitted too. If a table has more than one visible class, the server reads and combines
only the intersections of rows and schema the reader may see.

Specific grants do not cross their scope:

- a row grant exposes that row and its descendants, while the reader still sees only columns they can read;
- a column grant exposes that column and its descendants, while the reader still sees only rows they can read;
- a table grant exposes the table's readable schema and rows under the table rule;
- a cell is readable only when its row, column, class and ancestors are all readable.

- [x] View reads nodes, columns, notes, pictures and files.
- [x] Comment and Add notes read comments too.
- [x] Edit also reads the history, and who made which change.
- [x] Admin and Owner also see who has access.
- [x] People below Edit get no email addresses, no user ids and no list of readers.
- [x] A private note is read only by its author and the people named on it.
- [x] A link to something you may not read shows as "Private item", without its name. (In a reference attribute,
      in a filter naming one, and in copied, exported and AI-fill text; a change told in words still says "a node".)
- [ ] **Private** is a mark on a node or column. It stops what comes from above: only the people named on it can read it,
      and everything under it.
- [x] Visitors of a public table don't show their cursors, and opening a node doesn't count as "last touched".
- [x] A visitor can't list which other tables are public: those open by their link only.
- [x] Nobody else hears of what is open by its link (in lists, search, live updates) until they open that link.
- [x] In what everyone keeps in one place (boards, tracked time, classes) each sees their own and what is shared with them.
- [ ] Search engines are told to stay out, unless that is switched on for the table. (They are told to stay out
      everywhere for now — robots meta and `X-Robots-Tag: noindex, nofollow`; the per-table switch is not there yet.)

## 4. The server

Every read has one rule, and one without a rule is refused. Whether a table shows a node is worked out by the server,
never taken from the request.

- [x] A table answer includes only readable table/view nodes, classes and their ancestors, attributes, columns and
      sub-columns. Row and cell authorization is checked again against that same readable schema.
- [ ] Reads apply row and column grants as an intersection. A table or class grant may widen rows, and a column grant may
      widen only the matching column tree; neither type rewrites or removes the other object's own grant.
- [ ] A specific-row or specific-column grant updates live reads and live updates immediately, including removal of
      already-sent rows or cells and offline copies that are no longer readable.
- [ ] Opening a private class or private attribute refuses or hides it in the same way as opening a private node.
- [x] Rows: only those you may read, without user ids and readers below Edit.
- [x] List of tables: your own and those shared with you.
- [x] Columns: those of the tables you may read, by the same rule on every way in.
- [x] Notes and comments: by what they are about, comments from Comment up.
- [x] Flags: by the node they are on.
- [x] Hidden rows and columns: each person has their own list.
- [x] Files: by an address that can't be guessed.
- [ ] Files: addresses signed for one reader, valid for a while.
- [x] History: from Edit.
- [x] Who has access: from Admin. Everyone sees their own level.
- [x] Live updates: nodes, notes, comments, flags and columns, each only to who may read it.
- [x] Others' cursors: from Comment.
- [x] `user_ids_can_read` is kept by the server: who may read the node by way 1, user ids and `public`, never email
      addresses, never written by a client. Way 2 is checked while reading, so sharing a large table doesn't rewrite its
      nodes, and unsharing works at once.

Switching the rules on:

- [x] A test asks every read as owner, invited viewer, stranger and signed out.
- [x] Every existing table gets an owner, so that someone can manage access.
- [x] That happens by a setup link the server prints: who opens it signed in owns what nobody owns, and chooses which
      tables stay open. It works once.
- [x] While nobody owns a table or class, whoever may edit it manages it: the app offers them to delete it, to place it
      and to choose which classes it shows, and the server takes it (`may_manage`, said with every table and class).
- [x] The server makes the app's own tables (boards, their items, tracked time) at its start: they belong to nobody who
      happened to be the first.
- [x] The rules are on.

## 5. The app

- [x] A public address skips the sign-in screen.
- [x] Signing in brings one back to the page and the cell it was started from. One that fails says why, and leaves whoever
      is signed in as they are.
- [ ] Sign in with Google, offered first. *Built and tested; the button shows once Google is switched on in the Supabase
      project (Authentication → Sign In / Providers).*
- [ ] Sign in on the deployed app, by email too. *The Supabase project sends everyone back to `http://localhost:3000`:
      the app's addresses are to be added to it (Authentication → URL Configuration).*
- [x] The table's first answer says your level, and one function decides from it what is offered.
- [x] A level the server does not say (or one the app has not heard of) holds nothing back here: the server decides.
- [x] The queue refuses a change your level doesn't allow before sending it.
- [x] Offline copies are kept per person, so the next one to sign in on the device doesn't see them.

## 6. Order of work

First section 4 (with the rules of section 3 it needs), then 5 and 2, then what is left of 1 and 3.

## 7. Questions (answers can go right here)

1. Existing tables have no owner, and most are open to everyone. Make them all private to you when the rules go on, and
   you then share what should be public? *Proposed: yes.*
2. May visitors of a public table read its notes? *Proposed: notes yes, comments no.*
3. "Continue without signing in": who owns what is made that way? *Proposed: the device gets an anonymous account of its
   own. Signing in later keeps everything.*
4. May an owner remove another owner, as in section 1, or only step down themselves? *Proposed: may remove.*


[ ] Compound-index decision
- [x] Keep `user_ids_can_read` as a GIN index. It answers membership with `@>` and is already created for
  user tables and shared object tables.
- [ ] For effective classes, add a GIN index to the effective-class array when it is materialized. `classes` and
  `superclasses` are already GIN-indexed as separate fields.
- [ ] For `last_touched`, `when_created` and `when_last_modified`, use descending B-tree indexes when that ordering
  is a real server read. A compound index with `user_ids_can_read` would not efficiently combine those use cases in
  PostgreSQL; filter by reader GIN, then sort by timestamp with a B-tree.
- [ ] Store ancestors as explicit node ids or a closure/parent table and index parent lookup separately. `parent_child`
  is currently GIN-indexed, but it is a direct-child adjacency array, not an ancestor lookup. A compound
  `user_ids_can_read + ancestors` GIN index is not required by the design.

### Measured on 2026-12-25

The question was whether `user_ids_can_read` needs compound indexes with effective classes, last touched, created, last
modified and ancestors. **Not now:** one index per field is enough.

Tried on 200,000 made-up nodes (about 13 times today's), on this computer, everything in memory, for people who can read
half of them, 5,000 and 200:

| Question | One index per field | Plus one GIN of readers + classes + ancestors | A row per reader and class, kept in order of time |
|---|---|---|---|
| Latest 50 of a class, by touched, created or modified | up to 3.9 ms | up to 3.3 ms | under 0.1 ms (only touched tried) |
| Latest 50 touched under a node | up to 4.3 ms | up to 0.6 ms | not tried |
| How many of a class (a page's total) | up to 23 ms | up to 17 ms | up to 9.5 ms |
| One edit | 0.04 ms | 0.05 ms | 0.13 ms |
| Size | 7 MB (the three GINs) | 7 MB more | 167 MB |

- Readers, classes and ancestors can share one index (GIN), but the three times can't join it: a GIN keeps no order.
  Postgres then uses either the readers' index and sorts, or walks the time index and skips what you may not read.
- On `nodes` today: effective classes have their GIN index, last touched has its own index. Created and last modified
  have none, and there is no list of ancestors.
- The new server doesn't filter by `user_ids_can_read` yet: it works out from the grants which classes and nodes you may
  read. So its own queries are what to measure next.

- [x] Measure the server's real queries (a page of a table, its total, recently used, search) as owner, invited viewer
      and visitor on 200,000 nodes, and add only the indexes that make one of them clearly faster.

**The new server's own queries**, the same day, on 191,573 nodes (163,284 of them in one table). The lists of tables,
classes and columns, recently used and history all took 2–40 ms. Only the pages of a table were slow, and equally slow
in every order, so no compound index would have helped. The time went elsewhere: the server put together everything a row
shows for all 163,284 rows, to then keep 50, and it looked for what is under a table's nodes by reading every node. Now
it finds the 50 rows first, and looks for the ones underneath through the table of links:

| Page of a table | Before | Now |
|---|---|---|
| 163,284 nodes, their owner, by time or name | 4.0 s | 0.25 s |
| ...page 1000 | 4.5 s | 0.25 s |
| ...by a number column (stars) | about 4 s | 0.4 s |
| ...someone invited to one of them | 1.2–1.7 s | 0.2 s |
| 3,984 nodes | 0.6–0.7 s | 0.05 s |
| Search in 163,284 nodes, their owner | 3.7 s | 2.2 s |

Most of what is left is counting: a page says how many rows there are in all, and for that every match must be read,
whatever the index.

- [x] The faster pages are live (they come with the new server).
- [ ] Search in a very large table under half a second. It reads every text of every row today; an index for that (three
      letters at a time) is fast, but takes hundreds of MB, so it needs a decision first.
