# Columns as nodes

Columns / sub-columns and items / sub-items share one structure, one code path and one UI.

## Decisions (2026-12-10)

- A **column is a node**, kept in **its own physical table** (`columns`), because a column can never become an
  item of another class. It is a node scope like the tables registry (`tables`): same shape as the node store,
  so every generic node operation works on it unchanged.
- A **class's columns are its children** in the tree; **sub-columns** are a column's children. Both use the
  `parent_child` relation (`many_to_many_assignments`, `table_id = 'columns'`) with the same fractional
  `position`, `moved_hlc` and `came_from` as items: one move code (concurrent moves: the later wins; a column
  cannot go into itself or into a deleted group).
- A **group** is a column with `custom_vals.is_group` (it may be empty); a column with child columns is shown as a
  group. Columns go only under a group column; there are no device-only groups.
- **No conversion** of existing columns: the old `custom_columns` / `table_custom_columns` tables are dropped.

## Storage

`columns` (node-shaped, like `nodes`):

| field | meaning |
|---|---|
| `id` | nanoid, or a human-readable id given by a power user (`stars_diff__7d`) |
| `full_name` | the column's name (was `title`) |
| `custom_vals` | `types`, `data_types`, `expression`, `description`, `read_only`, `source_path`, `ref_table_id`, `ref_class_ids` |
| `parent_child` | its child columns, in order (denormalized from the relation) |
| `cell_hlc`, `when_deleted`, audit fields | as on every node: per-cell last-write-wins, recycle bin, history |

Tree edges: `many_to_many_assignments (table_id 'columns', field_id 'parent_child', row_id = class id or group
column id, item_id = column id)`. A view's columns: its classes (and their superclasses, nearest first) and the
view itself as roots, then down `parent_child`, in `position` order.

Inheritance (SQL functions `class_links`, `classes_with_subclasses`, `column_owners`; in the app `classInstances.ts`,
`itemAttributes.ts`): a class inherits from its `superclasses`, what it is `part_of`, and the class it is nested under
in the classes tree. Attributes go down (a subclass has its superclasses' columns), items go up (a class's table also
lists the items of its subclasses). A column may be under several classes (`owner_ids`). A cell whose column belongs to
none of its item's classes is greyed out; editing it asks which class should get the attribute.

Per-view, not per column: frozen columns (`tables.view_options.frozen_column_ids`), widths and hidden columns
(per device, sent to the server).

## Phases (each one shipped working)

`- [x]` = live and tested, `- [ ]` = not yet.

1. **Backend**
   - [x] The `columns` scope (schema in `ensure_schema`, `node_scope` / `row_table_ident`).
   - [x] A view's columns are listed from the relation tree; making a column = a node + its place under its class or
         group; moving it = `move_relation_item`. The column API keeps its shape (`parent_ids`, `is_group` derived).
   - [x] Sub-field columns made by the backend (`stars_diff__7d`) go under their parent.
2. **Frontend tree**
   - [x] Device-only column groups are gone: a header dropped on the middle of another makes a real group column; a group
         header renames its Full Name.
   - [x] A group's menu has "Ungroup": the group goes, its columns stay at its place, in their order. A column made or
     moved here is at its place at once, also when the columns are read again before the server has it.
   - [ ] The server does so too for whatever deletes a group through its API, in every class that has the group, and a
     list where two items got the same position key takes things in between again (it refused them for good, which held
     back all later changes). *Built and tested; works from the next update of the server on.*
   - [x] The setup's indent / outdent / Alt+arrows / drag and drop, and a header dragged before a stored sibling, save
         the place in the column tree with the items' queued move (`move_relation_item` on the `columns` scope,
         `syncClient.moveColumn`: kept on the device first, works offline). Each column carries `tree_parent_id` (its
         group, or its class / view), so the client knows where a move starts.
   - [x] Access to a column is its owner's (the class / view at the top of its column tree): columns carry no grants of
         their own.
   - [ ] The column tree is built by the same tree code as rows (`rowTree`).
   - [ ] Built-in columns (#, When Created…, Classes) have a shared order too, not only this device's.
3. **Cells**
   - [x] A column's settings (name, types, formula, description, …) are its cells: queued, merged and in the history like
         any cell.
   - [ ] The columns setup stops being a special virtual table and is a view of the `columns` scope zoomed into the class.

## What may be under what

`- [x]` = live and tested, `- [ ]` = not yet.

A class says it for its items, in two of its own fields (`sync_model/src/nesting.rs` decides, for the app and the server
alike). `allow_sub_items_class_ids`: which classes their sub-items may have; `allow_parents_of_class_ids`: under items of
which classes they may be put. A subclass of a class named there counts too. Left empty, anything goes. A class without a
rule of its own has that of the nearest class it inherits from; an item of several classes may do what any of them allows.
Items without a class, and the top level, are always allowed. (What a *view* lists as "Sub-items may be" only decides what
it shows and what class a new sub-item gets.)

- [x] Both are set in the view settings of the class's table ("Rules of the class …"), by name, and show as columns in
      the table of classes. A class ticked as allowed under its items shows in that table too.
- [x] A node is not made, moved (keys, dragging, "Move into"), pasted or added under a node that may not hold it; the app
      says which class allows what.
- [x] A new sub-item gets a class that its parent may hold: the first that the table shows among sub-items; none if none
      of them fits.
- [x] A node's classes are not changed to ones that its parent, or its sub-items, don't go with.
- [x] What is under something it may not be under since before the rule stays, and is marked (a dashed ring on its handle).
- [ ] The server refuses such a change too (for whatever writes through its API). Built and tested; works from the next
      update of the server on. It holds a change of a node's classes to the rules of its parents only, not to what is
      under it.

## Required columns

`- [x]` = live and tested, `- [ ]` = not yet.

- [x] A column can be required ("Required" in its properties). A node is not added without a value in it: the Add dialog
      lists such columns first and asks for them, and the keys that add a node in place (Enter, Ctrl+Enter…) open it.
- [x] A required value can be changed, not taken away: by clearing the cell, in its editor, by pasting, filling or
      replacing. The app says why. Undo still goes back to how it was.
- [x] A node that lacks a required value is not duplicated or pasted here.
- [x] Cells that were empty before the column was required are marked; everything else in their node can be edited.
- [x] Rows of an imported file that lack a required value are left out: the dialog says how many and why before, and they
      can be copied afterwards. A file's column can go into a column of links (by the linked nodes' names).
- [x] Names in a file that fit no node: the import says which and offers to make those nodes, in the class that the
      column links to (where a name is all that class requires). One undo takes them back with the rows. Not for links to
      the table that is imported into: such a name may be another row of the file.
- [x] The AI fill looks a new node's required values up first and adds it with them, or not at all. Where nodes need
      something it can't fill in (a link, a file), it adds none and says why.
- [ ] The AI fill fills columns of links too, from the nodes there are.
- [x] A node of a class that requires something is not made from a reference's picker by its name alone: the picker says
      what it needs and links to its table. (Offline, for a class never seen on this device: it is made, and marked.)
- [ ] It is made right there: the picker asks for what the class requires.
- [ ] The server refuses a node without its required values too (for whatever writes through its API).
