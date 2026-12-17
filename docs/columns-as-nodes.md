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

1. **Backend**: the `columns` scope (schema in `ensure_schema`, `node_scope` / `row_table_ident`), listing a
   view's columns from the relation tree, creating a column = node + place under its class or group,
   moving = `move_relation_item`. The column API keeps its shape (`parent_ids`, `is_group` derived) so the
   frontend works unchanged. Backend-created sub-field columns (`stars_diff__7d`) go under their parent.
2. **Frontend tree**: the column tree is built by the same tree code as rows (`rowTree`); device-only column
   groups are removed; the columns setup's rows are the column nodes and indent / outdent / Alt+arrows /
   **drag and drop** go through the outliner and the relation move, as for items.
   Done (2026-12-10): device-only groups are gone (a header dropped on the middle of another makes a real group
   column; a group header renames its Full Name); the setup's indent / outdent / Alt+arrows / drag and drop and a
   header dragged before a stored sibling save the place in the column tree with the items' queued move
   (`move_relation_item` on the `columns` scope, `syncClient.moveColumn`: kept on the device first, works
   offline). Each column carries `tree_parent_id` (its group, or its class / view) so the client knows where a
   move starts. Access to a column is its owner's (the class / view at the top of its column tree): columns
   carry no grants of their own. Built-in columns (#, When Created…, Classes) still follow only this
   device's column order. Still to do: the column tree built by `rowTree` itself.
3. **Cells**: a column's settings are its cells: Type, Formula, Description… are edited like any cell
   (`write_cell_at`, undo, history, remarks); the columns setup stops being a special virtual table and is a
   view of the `columns` scope zoomed into the class.
