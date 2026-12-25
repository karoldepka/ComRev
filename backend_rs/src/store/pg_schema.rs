// DDL-only schema statements for Postgres.
// Seed data (builtin tables/columns) lives in seed::upload_to_structable.
// DDL-only schema statements for Postgres.
// Seed data (builtin tables/columns) lives in seed::upload_to_structable.

pub const POSTGRES_SCHEMA: &[&str] = &[
    r#"
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id              TEXT PRIMARY KEY,
      schema_hash     TEXT NOT NULL,
      statement_index INTEGER NOT NULL,
      statement_sql   TEXT NOT NULL,
      applied_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    "#,
    r#"
    CREATE OR REPLACE FUNCTION set_row_when_last_modified()
    RETURNS TRIGGER LANGUAGE plpgsql AS $$
    BEGIN
      -- Rows (nodes): any change to their data stamps when_last_modified, unless the UPDATE sets it itself
      -- (sync repair keeps the other store's time). Updates touching only creation metadata, or nothing, don't.
      -- Effective classes are worked out (a class gaining a superclass is no edit of its instances), and opening a
      -- node (when_last_touched alone) is no edit either.
      IF NEW.when_last_modified IS NOT DISTINCT FROM OLD.when_last_modified
         AND (to_jsonb(NEW) - 'when_last_modified' - 'when_last_touched' - 'when_created' - 'who_created' - 'modify_count' - 'effective_classes')
             IS DISTINCT FROM (to_jsonb(OLD) - 'when_last_modified' - 'when_last_touched' - 'when_created' - 'who_created' - 'modify_count' - 'effective_classes') THEN
        NEW.when_last_modified := NOW();
      END IF;
      -- An edit is a touch: when_last_touched (opened or edited) is never before when_last_modified.
      IF NEW.when_last_modified IS DISTINCT FROM OLD.when_last_modified AND to_jsonb(NEW) ? 'when_last_touched' THEN
        NEW.when_last_touched := GREATEST(NEW.when_last_touched, NEW.when_last_modified);
      END IF;
      RETURN NEW;
    END;
    $$;
    "#,
    r#"
    CREATE OR REPLACE FUNCTION set_when_last_modified()
    RETURNS TRIGGER LANGUAGE plpgsql AS $$
    BEGIN
      -- An UPDATE that sets when_last_modified itself (sync repair, replication) keeps it;
      -- any other UPDATE is stamped now.
      IF NEW.when_last_modified IS NOT DISTINCT FROM OLD.when_last_modified THEN
        NEW.when_last_modified := NOW();
      END IF;
      RETURN NEW;
    END;
    $$;
    "#,
    r#"
    CREATE TABLE IF NOT EXISTS remarks (
      id TEXT PRIMARY KEY,
      body TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'note',
      is_private BOOLEAN NOT NULL DEFAULT false,
      resolved_at TIMESTAMPTZ,
      who_created TEXT,
      when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      who_last_modified TEXT,
      when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      modify_count INTEGER NOT NULL DEFAULT 0
    );
    "#,
    r#"
    ALTER TABLE remarks
      ADD COLUMN IF NOT EXISTS body TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'note',
      ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS who_created TEXT,
      ADD COLUMN IF NOT EXISTS when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      ADD COLUMN IF NOT EXISTS who_last_modified TEXT,
      ADD COLUMN IF NOT EXISTS when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      ADD COLUMN IF NOT EXISTS modify_count INTEGER NOT NULL DEFAULT 0;
    "#,
    r#"
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'remarks_kind_check') THEN
        ALTER TABLE remarks ADD CONSTRAINT remarks_kind_check CHECK (kind IN ('note', 'comment'));
      END IF;
    END $$;
    "#,
    "DROP TRIGGER IF EXISTS trg_remarks_when_last_modified ON remarks;",
    "CREATE TRIGGER trg_remarks_when_last_modified BEFORE UPDATE ON remarks FOR EACH ROW EXECUTE FUNCTION set_when_last_modified();",
    r#"
    CREATE TABLE IF NOT EXISTS remark_targets (
      remark_id TEXT NOT NULL REFERENCES remarks(id) ON DELETE CASCADE,
      row_id TEXT NOT NULL DEFAULT '',
      column_id TEXT NOT NULL,
      PRIMARY KEY (remark_id, row_id, column_id)
    );
    "#,
    r#"
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'remark_targets' AND column_name = 'repo_id'
      ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'remark_targets' AND column_name = 'row_id'
      ) THEN
        ALTER TABLE remark_targets RENAME COLUMN repo_id TO row_id;
      END IF;
    END $$;
    "#,
    "ALTER TABLE remark_targets ALTER COLUMN row_id TYPE TEXT USING row_id::text;",
    "CREATE INDEX IF NOT EXISTS idx_remark_targets_cell ON remark_targets (row_id, column_id);",
    // The chunk of the cell's text a remark is about ('' = the whole cell).
    "ALTER TABLE remark_targets ADD COLUMN IF NOT EXISTS quote TEXT NOT NULL DEFAULT '';",
    // The table it was made in: whoever may see that table may read a remark on the header of a column all tables have.
    "ALTER TABLE remark_targets ADD COLUMN IF NOT EXISTS table_id TEXT NOT NULL DEFAULT '';",
    // Columns are nodes in their own scope (docs/columns-as-nodes.md): a node-shaped table; the column tree (a
    // class's columns, a group's columns) is the parent_child relation (table_id 'columns'). The old tables are
    // kept aside, renamed, not dropped (no conversion; nothing lost either).
    "ALTER TABLE IF EXISTS table_custom_columns RENAME TO legacy_table_custom_columns;",
    "ALTER TABLE IF EXISTS custom_columns RENAME TO legacy_custom_columns;",
    r#"
    CREATE TABLE IF NOT EXISTS columns (
      id                 TEXT        PRIMARY KEY,
      full_name          TEXT        NOT NULL DEFAULT '',
      custom_vals        JSONB       NOT NULL DEFAULT '{}'::jsonb,
      parent_child       JSONB       NOT NULL DEFAULT '[]'::jsonb,
      cell_hlc           JSONB       NOT NULL DEFAULT '{}'::jsonb,
      user_ids_can_read  TEXT[]      NOT NULL DEFAULT ARRAY[]::TEXT[],
      who_created        TEXT,
      when_created       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      who_last_modified  TEXT,
      when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      modify_count       INTEGER     NOT NULL DEFAULT 0,
      when_deleted       TIMESTAMPTZ
    );
    "#,
    "DROP TRIGGER IF EXISTS trg_columns_when_last_modified ON columns;",
    "CREATE TRIGGER trg_columns_when_last_modified BEFORE UPDATE ON columns FOR EACH ROW EXECUTE FUNCTION set_when_last_modified();",
    "CREATE INDEX IF NOT EXISTS idx_columns_custom_vals ON columns USING GIN (custom_vals);",
    // A JSON array of strings as text[] (anything else: empty), for settings kept in custom_vals.
    r#"
    CREATE OR REPLACE FUNCTION jsonb_text_array(value JSONB) RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$
      SELECT CASE WHEN jsonb_typeof(value) = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(value)) ELSE ARRAY[]::TEXT[] END
    $$;
    "#,
    // The words of a cell's text as people read them, for the filters: without its formatting tags, its entities as
    // characters, line breaks as spaces. Only text with formatting is HTML: in any other, "<" and "&" are what was
    // typed. A text with links has a second line, where each link is its title only ("see [the docs](…) first" is
    // found by "the docs first" and by the address). The app reads texts by the same rules (utils/plainWords.ts);
    // both are tested on sync_model/cases/plain_words.json.
    r#"
    CREATE OR REPLACE FUNCTION plain_words(value TEXT) RETURNS TEXT LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
    DECLARE
      words TEXT := value;
    BEGIN
      IF strpos(words, '<') > 0 AND words ~* '<(/?(b|strong|i|em|u|s|mark|br)\y[^>]*|span class="text-[a-z-]+")>' THEN
        words := regexp_replace(words, '<br\s*/?>', ' ', 'gi');
        words := regexp_replace(words, '</?(b|strong|i|em|u|s|mark|span)\y[^>]*>', '', 'gi');
        words := replace(replace(replace(replace(words, '&nbsp;', ' '), '&lt;', '<'), '&gt;', '>'), '&amp;', '&');
      END IF;
      words := translate(words, E'\n\r\t\u00A0', '    ');
      IF strpos(words, '](') > 0 THEN
        words := words || E'\n' || regexp_replace(words, '!?\[([^][]*)\]\([^()\s]+\)', '\1', 'g');
      END IF;
      RETURN words;
    END;
    $$;
    "#,
    r#"
    CREATE TABLE IF NOT EXISTS cell_flags (
      id TEXT PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      color TEXT NOT NULL,
      who_created TEXT,
      when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      who_last_modified TEXT,
      when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      modify_count INTEGER NOT NULL DEFAULT 0
    );
    "#,
    "ALTER TABLE cell_flags ADD COLUMN IF NOT EXISTS who_created TEXT, ADD COLUMN IF NOT EXISTS when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(), ADD COLUMN IF NOT EXISTS who_last_modified TEXT, ADD COLUMN IF NOT EXISTS when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(), ADD COLUMN IF NOT EXISTS modify_count INTEGER NOT NULL DEFAULT 0;",
    "DROP TRIGGER IF EXISTS trg_cell_flags_when_last_modified ON cell_flags;",
    "CREATE TRIGGER trg_cell_flags_when_last_modified BEFORE UPDATE ON cell_flags FOR EACH ROW EXECUTE FUNCTION set_when_last_modified();",
    r#"
    CREATE TABLE IF NOT EXISTS hidden_rows (
      id TEXT PRIMARY KEY,
      row_id TEXT NOT NULL UNIQUE,
      who_created TEXT,
      when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      who_last_modified TEXT,
      when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      modify_count INTEGER NOT NULL DEFAULT 0
    );
    "#,
    r#"
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'hidden_rows' AND column_name = 'repo_id'
      ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'hidden_rows' AND column_name = 'row_id'
      ) THEN
        ALTER TABLE hidden_rows RENAME COLUMN repo_id TO row_id;
      END IF;
    END $$;
    "#,
    "ALTER TABLE hidden_rows ALTER COLUMN row_id TYPE TEXT USING row_id::text;",
    "ALTER TABLE hidden_rows ADD COLUMN IF NOT EXISTS who_created TEXT, ADD COLUMN IF NOT EXISTS when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(), ADD COLUMN IF NOT EXISTS who_last_modified TEXT, ADD COLUMN IF NOT EXISTS when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(), ADD COLUMN IF NOT EXISTS modify_count INTEGER NOT NULL DEFAULT 0;",
    "DROP TRIGGER IF EXISTS trg_hidden_rows_when_last_modified ON hidden_rows;",
    "CREATE TRIGGER trg_hidden_rows_when_last_modified BEFORE UPDATE ON hidden_rows FOR EACH ROW EXECUTE FUNCTION set_when_last_modified();",
    r#"
    CREATE TABLE IF NOT EXISTS hidden_columns (
      id TEXT PRIMARY KEY,
      column_id TEXT NOT NULL UNIQUE,
      who_created TEXT,
      when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      who_last_modified TEXT,
      when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      modify_count INTEGER NOT NULL DEFAULT 0
    );
    "#,
    "ALTER TABLE hidden_columns ADD COLUMN IF NOT EXISTS who_created TEXT, ADD COLUMN IF NOT EXISTS when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(), ADD COLUMN IF NOT EXISTS who_last_modified TEXT, ADD COLUMN IF NOT EXISTS when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(), ADD COLUMN IF NOT EXISTS modify_count INTEGER NOT NULL DEFAULT 0;",
    "DROP TRIGGER IF EXISTS trg_hidden_columns_when_last_modified ON hidden_columns;",
    "CREATE TRIGGER trg_hidden_columns_when_last_modified BEFORE UPDATE ON hidden_columns FOR EACH ROW EXECUTE FUNCTION set_when_last_modified();",
    r#"
    CREATE TABLE IF NOT EXISTS operations_log (
      seq         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id          TEXT NOT NULL UNIQUE,
      op          TEXT NOT NULL,
      payload     JSONB NOT NULL,
      tx_id       TEXT,
      client_id   TEXT,
      who_created TEXT,
      when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      applied_at  TIMESTAMPTZ
    );
    "#,
    "ALTER TABLE operations_log ADD COLUMN IF NOT EXISTS tx_id TEXT, ADD COLUMN IF NOT EXISTS client_id TEXT, ADD COLUMN IF NOT EXISTS who_created TEXT, ADD COLUMN IF NOT EXISTS when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(), ADD COLUMN IF NOT EXISTS applied_at TIMESTAMPTZ;",
    "ALTER TABLE operations_log ADD COLUMN IF NOT EXISTS seq BIGINT GENERATED ALWAYS AS IDENTITY;",
    "CREATE INDEX IF NOT EXISTS idx_ops_log_created ON operations_log (when_created DESC);",
    "CREATE INDEX IF NOT EXISTS idx_ops_log_op ON operations_log (op);",
    // Edit history: what each edit touched (from its payload, see sync_model::history::edit_targets), for the history views.
    "ALTER TABLE operations_log ADD COLUMN IF NOT EXISTS table_id TEXT, ADD COLUMN IF NOT EXISTS row_id TEXT, ADD COLUMN IF NOT EXISTS column_id TEXT, ADD COLUMN IF NOT EXISTS node_ids TEXT[] NOT NULL DEFAULT '{}';",
    // The device an edit was made on and its clock (sync_model::hlc): who made it when nobody was signed in, and what
    // a device and the server compare to tell which operations the other lacks.
    "ALTER TABLE operations_log ADD COLUMN IF NOT EXISTS device_id TEXT, ADD COLUMN IF NOT EXISTS hlc TEXT;",
    "CREATE INDEX IF NOT EXISTS idx_ops_log_device ON operations_log (device_id, hlc);",
    "CREATE INDEX IF NOT EXISTS idx_ops_log_table_history ON operations_log (table_id, when_created DESC);",
    "CREATE INDEX IF NOT EXISTS idx_ops_log_cell_history ON operations_log (row_id, column_id, when_created DESC);",
    "CREATE INDEX IF NOT EXISTS idx_ops_log_node_history ON operations_log USING GIN (node_ids);",
    "CREATE INDEX IF NOT EXISTS idx_ops_log_user_history ON operations_log (who_created, when_created DESC);",
    // Entries logged before the targets were recorded get them filled in at start (ops_log::backfill_edit_targets).
    "ALTER TABLE operations_log ADD COLUMN IF NOT EXISTS targets_filled BOOLEAN NOT NULL DEFAULT false;",
    "CREATE INDEX IF NOT EXISTS idx_ops_log_targets_unfilled ON operations_log (seq) WHERE NOT targets_filled;",
    r#"
    CREATE TABLE IF NOT EXISTS tables (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      who_created TEXT,
      when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      who_last_modified TEXT,
      when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      modify_count INTEGER NOT NULL DEFAULT 0
    );
    "#,
    "INSERT INTO tables (id, title, description)
     VALUES ('classes', 'Classes', 'Row class definitions and class metadata.')
     ON CONFLICT (id) DO NOTHING;",
    "ALTER TABLE tables ADD COLUMN IF NOT EXISTS description TEXT, ADD COLUMN IF NOT EXISTS who_created TEXT, ADD COLUMN IF NOT EXISTS when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(), ADD COLUMN IF NOT EXISTS who_last_modified TEXT, ADD COLUMN IF NOT EXISTS when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(), ADD COLUMN IF NOT EXISTS modify_count INTEGER NOT NULL DEFAULT 0;",
    // A deleted table (view) is kept, marked, so undo and the recycle bin can bring it back.
    "ALTER TABLE tables ADD COLUMN IF NOT EXISTS when_deleted TIMESTAMPTZ;",
    "DROP TRIGGER IF EXISTS trg_tables_when_last_modified ON tables;",
    "CREATE TRIGGER trg_tables_when_last_modified BEFORE UPDATE ON tables FOR EACH ROW EXECUTE FUNCTION set_when_last_modified();",
    r#"
    DO $$
    DECLARE
      t TEXT;
    BEGIN
      FOREACH t IN ARRAY ARRAY['remarks','remark_targets','columns','cell_flags','hidden_rows','hidden_columns','operations_log','tables'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
      END LOOP;
    END $$;
    "#,
    // Ensure Supabase JWT roles exist so RLS policies compile on plain Postgres (Neon, local dev).
    // On real Supabase these roles already exist; the DO block is a no-op there. Roles belong to the whole
    // server: another database on it, set up at the same moment, may create them between the look and the CREATE.
    r#"
    DO $$
    DECLARE
      role_name TEXT;
    BEGIN
      FOREACH role_name IN ARRAY ARRAY['authenticated', 'anon'] LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
          BEGIN
            EXECUTE format('CREATE ROLE %I NOLOGIN', role_name);
          EXCEPTION WHEN duplicate_object OR unique_violation THEN
            NULL;
          END;
        END IF;
      END LOOP;
    END $$;
    "#,
    // The databases answer this server only, which checks who may see what (docs/auth.md): the policies that let their
    // own APIs read and write everything are gone. See also CLOSED_TO_OTHERS_SQL.
    r#"
    DO $$
    DECLARE
      policy RECORD;
    BEGIN
      FOR policy IN
        SELECT tablename, policyname FROM pg_policies
        WHERE schemaname = current_schema() AND policyname IN (
          'remarks_public_read', 'remark_targets_public_read', 'columns_public_read', 'columns_auth_write', 'flags_public_read',
          'hidden_rows_public_read', 'hidden_cols_public_read', 'ops_log_public_read', 'tables_public_read', 'tables_auth_write',
          'row_classes_public_read', 'row_classes_auth_write', 'many_to_many_assignments_public_read',
          'many_to_many_assignments_auth_write', 'custom_cols_public_read', 'custom_cols_auth_write',
          'table_custom_columns_public_read', 'table_custom_columns_auth_write')
      LOOP
        EXECUTE format('DROP POLICY %I ON %I', policy.policyname, policy.tablename);
      END LOOP;
    END $$;
    "#,
    // ── Per-user-table physical tables ────────────────────────────────────────
    // For every entry in the `tables` registry, ensure a physical PG table exists
    // (named "t_<id>") with a custom_vals JSONB column and GIN index.
    r#"
    DO $$
    DECLARE
      t   RECORD;
      tbl TEXT;
    BEGIN
      FOR t IN SELECT id FROM tables LOOP
        tbl := 't_' || t.id;
        EXECUTE format($sql$
          CREATE TABLE IF NOT EXISTS %I (
            id                TEXT        PRIMARY KEY,
            when_created      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            when_last_modified TIMESTAMPTZ,
            who_created       TEXT,
            who_last_modified TEXT,
            modify_count      INTEGER     NOT NULL DEFAULT 0,
            full_name         TEXT        NOT NULL DEFAULT '',
            custom_vals       JSONB       NOT NULL DEFAULT '{}'::jsonb
          )
        $sql$, tbl);
        EXECUTE format(
          'ALTER TABLE %I ADD COLUMN IF NOT EXISTS full_name TEXT NOT NULL DEFAULT ''''',
          tbl
        );
        EXECUTE format(
          'ALTER TABLE %I ADD COLUMN IF NOT EXISTS custom_vals JSONB NOT NULL DEFAULT ''{}''::jsonb',
          tbl
        );
        EXECUTE format(
          'CREATE INDEX IF NOT EXISTS %I ON %I USING GIN (custom_vals)',
          'idx_' || t.id || '_custom_vals', tbl
        );
        EXECUTE format(
          'CREATE INDEX IF NOT EXISTS %I ON %I USING GIN (to_tsvector(''simple'', COALESCE(full_name, '''')))',
          'idx_' || t.id || '_full_name_fts', tbl
        );
      END LOOP;
    END $$;
    "#,
    // ── Row classes ────────────────────────────────────────────────────────────
    r#"
    CREATE TABLE IF NOT EXISTS row_classes (
      id TEXT PRIMARY KEY,
      table_id TEXT NOT NULL,
      name TEXT NOT NULL,
      color TEXT,
      superclasses JSONB NOT NULL DEFAULT '[]'::jsonb,
      when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      who_created TEXT,
      who_last_modified TEXT,
      when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      modify_count INTEGER NOT NULL DEFAULT 0
    );
    "#,
    "ALTER TABLE row_classes ADD COLUMN IF NOT EXISTS who_created TEXT, ADD COLUMN IF NOT EXISTS when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(), ADD COLUMN IF NOT EXISTS who_last_modified TEXT, ADD COLUMN IF NOT EXISTS when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(), ADD COLUMN IF NOT EXISTS modify_count INTEGER NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS superclasses JSONB NOT NULL DEFAULT '[]'::jsonb;",
    "DROP TRIGGER IF EXISTS trg_row_classes_when_last_modified ON row_classes;",
    "CREATE TRIGGER trg_row_classes_when_last_modified BEFORE UPDATE ON row_classes FOR EACH ROW EXECUTE FUNCTION set_when_last_modified();",
    "CREATE INDEX IF NOT EXISTS idx_row_classes_table_id ON row_classes (table_id);",
    "CREATE INDEX IF NOT EXISTS idx_row_classes_superclasses ON row_classes USING GIN (superclasses);",
    // Generic many-to-many junction table. field_id names the relationship
    // (e.g. 'classes'). item_id is the referenced object id. No FK so it
    // works across multiple entity tables.
    r#"
    CREATE TABLE IF NOT EXISTS many_to_many_assignments (
      row_id   TEXT NOT NULL,
      item_id  TEXT NOT NULL,
      field_id TEXT NOT NULL,
      table_id TEXT NOT NULL,
      when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (table_id, row_id, field_id, item_id)
    );
    "#,
    "ALTER TABLE many_to_many_assignments ADD COLUMN IF NOT EXISTS table_id TEXT, ADD COLUMN IF NOT EXISTS when_created TIMESTAMPTZ NOT NULL DEFAULT NOW();",
    // Order of an item in its list (fractional key, compared bytewise): moving one item writes only its key.
    "ALTER TABLE many_to_many_assignments ADD COLUMN IF NOT EXISTS position TEXT COLLATE \"C\";",
    // An entry keeps its identity when it moves (e.g. a node to another parent): when it last moved (hybrid
    // logical clock: of concurrent moves the later wins) and every list it came from (only ever added to).
    "ALTER TABLE many_to_many_assignments ADD COLUMN IF NOT EXISTS moved_hlc TEXT COLLATE \"C\", ADD COLUMN IF NOT EXISTS came_from JSONB NOT NULL DEFAULT '[]'::jsonb;",
    r#"
    UPDATE many_to_many_assignments mma
    SET table_id = rc.table_id
    FROM row_classes rc
    WHERE mma.table_id IS NULL
      AND mma.field_id = 'classes'
      AND mma.item_id = rc.id;
    "#,
    "UPDATE many_to_many_assignments SET table_id = '' WHERE table_id IS NULL;",
    "ALTER TABLE many_to_many_assignments ALTER COLUMN table_id SET NOT NULL;",
    // Ensure older copies of the generic junction table include table_id in the
    // primary key, because row IDs only need to be unique within a table.
    r#"
    DO $$
    DECLARE
      pkey_name TEXT;
    BEGIN
      SELECT conname
      INTO pkey_name
      FROM pg_constraint
        WHERE conrelid = 'many_to_many_assignments'::regclass
          AND contype = 'p'
          AND pg_get_constraintdef(oid) <> 'PRIMARY KEY (table_id, row_id, field_id, item_id)';
      IF pkey_name IS NOT NULL THEN
        EXECUTE format(
          'ALTER TABLE many_to_many_assignments DROP CONSTRAINT %I',
          pkey_name
        );
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'many_to_many_assignments'::regclass
          AND contype = 'p'
      ) THEN
        ALTER TABLE many_to_many_assignments
          ADD CONSTRAINT many_to_many_assignments_pkey
          PRIMARY KEY (table_id, row_id, field_id, item_id);
      END IF;
    END $$;
    "#,
    // Preserve assignments created by the earlier row-class-specific junction
    // table before removing it.
    r#"
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = current_schema() AND tablename = 'row_class_assignments') THEN
        INSERT INTO many_to_many_assignments (table_id, row_id, field_id, item_id)
        SELECT table_id, row_id, 'classes', class_id
        FROM row_class_assignments
        ON CONFLICT DO NOTHING;
        DROP TABLE row_class_assignments CASCADE;
      END IF;
    END $$;
    "#,
    "CREATE INDEX IF NOT EXISTS idx_mma_row_field ON many_to_many_assignments (table_id, row_id, field_id);",
    "CREATE INDEX IF NOT EXISTS idx_mma_item ON many_to_many_assignments (table_id, item_id);",
    "CREATE INDEX IF NOT EXISTS idx_mma_parent_lookup ON many_to_many_assignments (table_id, field_id, item_id);",
    r#"
    DO $$
    BEGIN
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', 'row_classes');
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', 'many_to_many_assignments');
    END $$;
    "#,
    // Add `classes` JSONB column to all existing per-table physical tables.
    r#"
    DO $$
    DECLARE
      t RECORD;
      tbl TEXT;
    BEGIN
      FOR t IN SELECT id FROM tables LOOP
        tbl := 't_' || t.id;
        IF EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = current_schema() AND table_name = tbl
        ) THEN
          EXECUTE format(
            'ALTER TABLE %I ADD COLUMN IF NOT EXISTS full_name TEXT NOT NULL DEFAULT ''''',
            tbl
          );
          EXECUTE format(
            'ALTER TABLE %I ADD COLUMN IF NOT EXISTS classes JSONB NOT NULL DEFAULT ''[]''::jsonb',
            tbl
          );
          EXECUTE format(
            'ALTER TABLE %I ADD COLUMN IF NOT EXISTS parent_child JSONB NOT NULL DEFAULT ''[]''::jsonb',
            tbl
          );
          EXECUTE format(
            'CREATE INDEX IF NOT EXISTS %I ON %I USING GIN (classes)',
            'idx_' || t.id || '_classes', tbl
          );
          EXECUTE format(
            'CREATE INDEX IF NOT EXISTS %I ON %I USING GIN (parent_child)',
            'idx_' || t.id || '_parent_child', tbl
          );
          EXECUTE format(
            'CREATE INDEX IF NOT EXISTS %I ON %I USING GIN (to_tsvector(''simple'', COALESCE(full_name, '''')))',
            'idx_' || t.id || '_full_name_fts', tbl
          );
          EXECUTE format(
            'CREATE INDEX IF NOT EXISTS %I ON %I (LOWER(full_name))',
            'idx_' || t.id || '_full_name_lower', tbl
          );
          EXECUTE format(
            'UPDATE %I
             SET full_name = COALESCE(
               NULLIF(full_name, ''''),
               NULLIF(custom_vals->>''full_name'', ''''),
               NULLIF(custom_vals->>''fullName'', ''''),
               NULLIF(custom_vals->>''title'', ''''),
               NULLIF(custom_vals->>''name'', ''''),
               ''''
             )
             WHERE full_name = ''''',
            tbl
          );
          EXECUTE format(
            'UPDATE %I SET custom_vals = custom_vals - ''classes'' - ''parent_child'' - ''full_name'' - ''fullName'' WHERE custom_vals ? ''classes'' OR custom_vals ? ''parent_child'' OR custom_vals ? ''full_name'' OR custom_vals ? ''fullName''',
            tbl
          );
          EXECUTE format(
            'UPDATE %I r
             SET classes = COALESCE((
               SELECT jsonb_agg(m.item_id ORDER BY m.when_created, m.item_id)
               FROM many_to_many_assignments m
             WHERE m.table_id = %L AND m.row_id = r.id AND m.field_id = ''classes''
             ), ''[]''::jsonb)',
            tbl, t.id
          );
          EXECUTE format(
            'UPDATE %I r
             SET parent_child = COALESCE((
               SELECT jsonb_agg(m.item_id ORDER BY m.when_created, m.item_id)
               FROM many_to_many_assignments m
               WHERE m.table_id = %L AND m.row_id = r.id AND m.field_id = ''parent_child''
             ), ''[]''::jsonb)',
            tbl, t.id
          );
        END IF;
      END LOOP;
    END $$;
    "#,
    // Add when_deleted soft-delete column + index to all existing per-user-table physical tables.
    r#"
    DO $$
    DECLARE
      user_table RECORD;
    BEGIN
      FOR user_table IN SELECT id FROM tables WHERE to_regclass(quote_ident('t_' || id)) IS NOT NULL LOOP
        EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS when_deleted TIMESTAMPTZ', 't_' || user_table.id);
        EXECUTE format(
          'CREATE INDEX IF NOT EXISTS %I ON %I (when_deleted) WHERE when_deleted IS NOT NULL',
          'idx_' || user_table.id || '_when_deleted', 't_' || user_table.id
        );
      END LOOP;
    END $$;
    "#,
    "ALTER TABLE tables ADD COLUMN IF NOT EXISTS tagline TEXT;",
    // Cell files (bytes referenced from cell values by id).
    r#"
    CREATE TABLE IF NOT EXISTS files (
      id           TEXT        PRIMARY KEY,
      name         TEXT        NOT NULL,
      mime_type    TEXT        NOT NULL,
      size_bytes   BIGINT      NOT NULL,
      content      BYTEA       NOT NULL,
      who_created  TEXT,
      when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      when_deleted TIMESTAMPTZ
    );
    "#,
    // Child tables: ordered child table ids, same shape as a row's parent_child.
    "ALTER TABLE tables ADD COLUMN IF NOT EXISTS parent_child JSONB NOT NULL DEFAULT '[]'::jsonb;",
    "CREATE INDEX IF NOT EXISTS idx_tables_parent_child ON tables USING GIN (parent_child);",
    // Read access list: every object carries the ids of the users who may read it
    // (empty = no per-user grants). GIN-indexed for `user_ids_can_read @> ARRAY[$user]`.
    r#"
    DO $$
    DECLARE
      tbl TEXT;
    BEGIN
      -- Materialize the names first: altering `tables` while a loop cursor reads it fails.
      FOREACH tbl IN ARRAY
        ARRAY['remarks','columns','cell_flags','hidden_rows','hidden_columns','tables','row_classes','files']
        || COALESCE((SELECT array_agg('t_' || id) FROM tables), ARRAY[]::TEXT[])
      LOOP
        IF EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = current_schema() AND table_name = tbl
        ) THEN
          EXECUTE format(
            'ALTER TABLE %I ADD COLUMN IF NOT EXISTS user_ids_can_read TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]',
            tbl
          );
          EXECUTE format(
            'CREATE INDEX IF NOT EXISTS %I ON %I USING GIN (user_ids_can_read)',
            'idx_' || tbl || '_user_ids_can_read', tbl
          );
        END IF;
      END LOOP;
    END $$;
    "#,
    // Text custom-column indexes on the full value reject long cells ("index row requires N
    // bytes"); rebuild them on a 256-char prefix, matching pg.rs text_sort_key(). Only this schema's indexes
    // are read: the view pg_indexes reads every schema's, and fails when one of them is dropped meanwhile.
    r#"
    DO $$
    DECLARE
      ix RECORD;
      definition TEXT;
    BEGIN
      FOR ix IN
        SELECT pg_class.oid, relname FROM pg_class JOIN pg_namespace ON pg_namespace.oid = relnamespace
        WHERE nspname = current_schema() AND relkind = 'i' AND relname LIKE 'idx_cv_%'
      LOOP
        definition := pg_get_indexdef(ix.oid);
        CONTINUE WHEN definition !~ 'USING btree \(\((.*)\)\)$'
          OR definition ~ '::(numeric|timestamp)'
          OR definition ~ '(left\(|DESC|ASC)';
        EXECUTE format('DROP INDEX %I.%I', current_schema(), ix.relname);
        EXECUTE regexp_replace(definition, 'USING btree \(\((.*)\)\)$', 'USING btree ((left(\1, 256)))');
      END LOOP;
    END $$;
    "#,
    // Matrix columns: one row per X-at-y cell, so edits of different cells never conflict and both
    // sides (rows, instances) read the same values.
    r#"
    CREATE TABLE IF NOT EXISTS matrix_cells (
      column_id          TEXT        NOT NULL,
      row_id             TEXT        NOT NULL,
      instance_id        TEXT        NOT NULL,
      value              JSONB       NOT NULL,
      who_created        TEXT,
      when_created       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      who_last_modified  TEXT,
      when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      modify_count       INTEGER     NOT NULL DEFAULT 0,
      PRIMARY KEY (column_id, row_id, instance_id)
    );
    "#,
    "CREATE INDEX IF NOT EXISTS idx_matrix_cells_instance ON matrix_cells (column_id, instance_id);",
    // Listing a page reads each row's cells by row id.
    "CREATE INDEX IF NOT EXISTS idx_matrix_cells_row ON matrix_cells (row_id);",
    // Signed-in users (Supabase Auth ids), recorded when first seen.
    r#"
    CREATE TABLE IF NOT EXISTS users (
      id             TEXT        PRIMARY KEY,
      email          TEXT,
      when_created   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      when_last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    "#,
    "CREATE INDEX IF NOT EXISTS idx_users_email ON users (lower(email));",
    // An op that can never apply (refused data, record gone) is skipped, not applied: the log stays truthful.
    "ALTER TABLE operations_log ADD COLUMN IF NOT EXISTS skipped_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS skip_reason TEXT;",
    // One-off (2026-12-01): two refused column creations were briefly marked applied instead of skipped.
    "UPDATE operations_log SET applied_at = NULL, skipped_at = NOW(), skip_reason = 'violates a check constraint (custom_columns types / data_types)' WHERE id IN ('FjM8uaqkmsOgiPIjhYD1R', 'qp-Ix2O__eI5gmnQouHlR') AND skipped_at IS NULL;",
    // Sharing: a principal ("public", "user:<id>", "email:<address>") has a level on a node and everything
    // under it. A whole table is the node (table_id 'tables', row_id = the table's id).
    r#"
    CREATE TABLE IF NOT EXISTS node_grants (
      table_id           TEXT        NOT NULL,
      row_id             TEXT        NOT NULL,
      principal          TEXT        NOT NULL,
      level              TEXT        NOT NULL,
      who_created        TEXT,
      when_created       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      who_last_modified  TEXT,
      when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      modify_count       INTEGER     NOT NULL DEFAULT 0,
      PRIMARY KEY (table_id, row_id, principal)
    );
    "#,
    // "What is shared with me": a principal's grants, per table.
    "CREATE INDEX IF NOT EXISTS idx_node_grants_principal ON node_grants (principal, table_id);",
    // An editor may be allowed to share it on, up to a level (`share_up_to`). Of two changes of a grant the later one
    // stands, by the clocks of the devices they were made on (`hlc`), whatever order they come in and on every database;
    // one taken away stays as a trace (level 'none'), so nothing older brings it back.
    "ALTER TABLE node_grants ADD COLUMN IF NOT EXISTS share_up_to TEXT NOT NULL DEFAULT 'none', ADD COLUMN IF NOT EXISTS hlc TEXT NOT NULL DEFAULT '';",
    r#"
    DO $$
    DECLARE
      known_levels TEXT;
    BEGIN
      FOR known_levels IN SELECT conname FROM pg_constraint WHERE conrelid = 'node_grants'::regclass AND contype = 'c' LOOP
        EXECUTE format('ALTER TABLE node_grants DROP CONSTRAINT %I', known_levels);
      END LOOP;
      ALTER TABLE node_grants ADD CONSTRAINT node_grants_levels_known CHECK (
        level IN ('none', 'view', 'comment', 'note', 'edit', 'admin', 'owner')
        AND share_up_to IN ('none', 'view', 'comment', 'note', 'edit'));
    END $$;
    "#,
    // Which level is higher is told by sync_model::access alone.
    "DROP FUNCTION IF EXISTS access_rank(TEXT);",
    // One-off when sharing arrived: every existing table stays editable by anyone (as before sign-in),
    // and a table created by a signed-in user is theirs. Owners can then restrict.
    "INSERT INTO node_grants (table_id, row_id, principal, level) SELECT 'tables', id, 'public', 'edit' FROM tables ON CONFLICT DO NOTHING;",
    "INSERT INTO node_grants (table_id, row_id, principal, level)
     SELECT 'tables', t.id, 'user:' || t.who_created, 'owner' FROM tables t JOIN users u ON u.id = t.who_created
     ON CONFLICT DO NOTHING;",
    // Tables are views of classes over one node store (see PgStore::ensure_node_store): a view's classes and
    // its options (e.g. which classes may be children: {"child_class_ids": [...]}).
    "ALTER TABLE tables ADD COLUMN IF NOT EXISTS class_ids TEXT[], ADD COLUMN IF NOT EXISTS view_options JSONB NOT NULL DEFAULT '{}'::jsonb;",
    "UPDATE tables SET class_ids = ARRAY[id] WHERE class_ids IS NULL AND id <> 'tables';",
    // Who put each class into the table ({"<class id>": "user:<id>"}; missing: someone signed out). Of the items of a
    // class the table gives others only what that person may give (sync_model::access::tables).
    "ALTER TABLE tables ADD COLUMN IF NOT EXISTS class_givers JSONB NOT NULL DEFAULT '{}'::jsonb;",
    // A table's settings are its cells: when each was last edited ({"<setting>": "<hybrid logical clock>"}).
    "ALTER TABLE tables ADD COLUMN IF NOT EXISTS cell_hlc JSONB NOT NULL DEFAULT '{}'::jsonb;",
    // The order people put the tables in (a fractional index; NULL: not ordered yet).
    "ALTER TABLE tables ADD COLUMN IF NOT EXISTS position TEXT COLLATE \"C\";",
    // Node ids are global: relation rows and grants on nodes are the node's, not the table's they were made in.
    r#"
    DELETE FROM many_to_many_assignments a
    WHERE a.table_id NOT IN ('tables', 'nodes')
      AND EXISTS (
        SELECT 1 FROM many_to_many_assignments b
        WHERE b.row_id = a.row_id AND b.field_id = a.field_id AND b.item_id = a.item_id
          AND (b.table_id = 'nodes' OR (b.table_id NOT IN ('tables', 'nodes') AND b.ctid < a.ctid))
      );
    "#,
    "UPDATE many_to_many_assignments SET table_id = 'nodes' WHERE table_id NOT IN ('tables', 'nodes');",
    // The class of classes is one Class (like Task or Milestone); its table (the list of classes) stays "Classes".
    // Only where nodes exist already: in a new database they are made after these statements (ensure_node_store),
    // with the class named "Class" from the start.
    r#"
    DO $$ BEGIN
      IF to_regclass('nodes') IS NOT NULL THEN
        UPDATE nodes SET full_name = 'Class' WHERE id = 'classes' AND full_name = 'Classes';
      END IF;
    END $$;
    "#,
    // A new node was last touched when it was made: When Created (the device's time, as sent), or, stored with later
    // edits (a copy from the other store, an import), its When Last Modified; a touch it comes with, when later still.
    r#"
    CREATE OR REPLACE FUNCTION set_row_when_last_touched_at_start()
    RETURNS TRIGGER LANGUAGE plpgsql AS $$
    BEGIN
      NEW.when_last_touched := GREATEST(NEW.when_last_touched, NEW.when_created, NEW.when_last_modified);
      RETURN NEW;
    END;
    $$;
    "#,
    // Nodes made before that took the server's time as their first touch, not their When Created (the device's):
    // a first touch that came only moments after it was made is its start.
    r#"
    DO $$ BEGIN
      IF to_regclass('nodes') IS NOT NULL
         AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'nodes' AND column_name = 'when_last_touched') THEN
        UPDATE nodes SET when_last_touched = GREATEST(when_created, when_last_modified)
         WHERE when_last_touched > GREATEST(when_created, when_last_modified)
           AND when_last_touched < GREATEST(when_created, when_last_modified) + interval '10 seconds';
      END IF;
    END $$;
    "#,
    // Everyone hides rows and columns for themselves (signed out: one list for all who are).
    r#"
    DO $$
    DECLARE
      once_for_all RECORD;
    BEGIN
      FOR once_for_all IN
        SELECT conrelid::regclass AS table_name, conname FROM pg_constraint
        WHERE contype = 'u' AND conrelid IN ('hidden_rows'::regclass, 'hidden_columns'::regclass)
      LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', once_for_all.table_name, once_for_all.conname);
      END LOOP;
    END $$;
    "#,
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_hidden_rows_of_person ON hidden_rows ((COALESCE(who_created, '')), row_id);",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_hidden_columns_of_person ON hidden_columns ((COALESCE(who_created, '')), column_id);",
    // One-off when the access rules came into force: what nobody had been given stays open to everyone, as it was, until
    // someone owns it. So nothing disappears. (Tables, and the registry of tables, to which the columns all tables have
    // belong.)
    "INSERT INTO node_grants (table_id, row_id, principal, level)
     SELECT 'tables', id, 'public', 'edit' FROM (SELECT id FROM tables UNION SELECT 'tables') known
     WHERE NOT EXISTS (SELECT 1 FROM node_grants given WHERE given.table_id = 'tables' AND given.row_id = known.id AND given.level <> 'none')
     ON CONFLICT DO NOTHING;",
    // Likewise the classes without a table, the boards and tracked times (of the classes everyone uses no table opens the
    // items), and the nodes no table shows: those whose classes are all gone, and those of no class that are under nothing.
    r#"
    DO $$ BEGIN
      IF to_regclass('nodes') IS NOT NULL
         AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'nodes' AND column_name = 'effective_classes') THEN
        INSERT INTO node_grants (table_id, row_id, principal, level)
        SELECT 'nodes', node.id, 'public', 'edit' FROM nodes node
        WHERE NOT EXISTS (SELECT 1 FROM tables WHERE tables.id = node.id)
          AND NOT EXISTS (SELECT 1 FROM node_grants given WHERE given.row_id = node.id AND given.level <> 'none')
          AND (node.classes ?| ARRAY['classes', 'board', 'time_periods']
               OR ((node.effective_classes = '[]'::jsonb OR node.classes ? 'board_item') AND NOT EXISTS (
                     SELECT 1 FROM many_to_many_assignments link
                     WHERE link.table_id = 'nodes' AND link.field_id = 'parent_child' AND link.item_id = node.id))
               OR (node.effective_classes <> '[]'::jsonb AND NOT EXISTS (
                     SELECT 1 FROM jsonb_array_elements_text(node.effective_classes) class_id
                     WHERE EXISTS (SELECT 1 FROM tables WHERE tables.id = class_id)
                        OR EXISTS (SELECT 1 FROM nodes class WHERE class.id = class_id AND class.classes ? 'classes'))))
        ON CONFLICT DO NOTHING;
      END IF;
    END $$;
    "#,
];

/// Only this server reads and writes the databases: on Supabase a new table is open to its web API until it is closed.
/// At every start, when all tables are there; what is closed already is left alone.
pub(super) const CLOSED_TO_OTHERS_SQL: &str = r#"
    DO $$
    DECLARE
      own RECORD;
    BEGIN
      FOR own IN
        SELECT class.relname, class.relrowsecurity,
               has_table_privilege('anon', class.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
               OR has_table_privilege('authenticated', class.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') AS is_open
        FROM pg_class class
        WHERE class.relnamespace = quote_ident(current_schema())::regnamespace AND class.relkind = 'r'
          AND (class.relname IN ('cell_flags', 'columns', 'files', 'hidden_columns', 'hidden_rows', 'many_to_many_assignments',
                                 'matrix_cells', 'node_grants', 'nodes', 'operations_log', 'remark_targets', 'remarks', 'row_classes',
                                 'schema_migrations', 'tables', 'users', 'legacy_custom_columns', 'legacy_table_custom_columns')
               OR class.relname LIKE 't\_%' OR class.relname LIKE 'migrated\_t\_%')
      LOOP
        IF NOT own.relrowsecurity THEN
          EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', own.relname);
        END IF;
        IF own.is_open THEN
          EXECUTE format('REVOKE ALL ON TABLE %I FROM anon, authenticated', own.relname);
        END IF;
      END LOOP;
    END $$;
"#;

/// Class inheritance as SQL functions. Which class inherits from which is the same for the rows and the columns of a view (and as in the app's
/// `classInstances.ts`): a class names its superclasses (`superclasses`, `part_of`), or is nested under one in the
/// classes tree. Deleted classes count for nothing. Made once the `nodes` table exists.
pub(super) const CLASS_INHERITANCE_SQL: &[&str] = &[
    r#"
    CREATE OR REPLACE FUNCTION class_links() RETURNS TABLE(subclass_id TEXT, superclass_id TEXT) LANGUAGE sql STABLE AS $$
      SELECT link.subclass_id, link.superclass_id
      FROM (
        SELECT row_id AS subclass_id, item_id AS superclass_id FROM many_to_many_assignments
        WHERE table_id = 'nodes' AND field_id IN ('superclasses', 'part_of')
        UNION ALL
        SELECT item_id, row_id FROM many_to_many_assignments WHERE table_id = 'nodes' AND field_id = 'parent_child'
      ) link
      JOIN nodes subclass ON subclass.id = link.subclass_id AND subclass.classes ? 'classes' AND subclass.when_deleted IS NULL
      JOIN nodes superclass ON superclass.id = link.superclass_id AND superclass.classes ? 'classes' AND superclass.when_deleted IS NULL
    $$;
    "#,
    r#"
    CREATE OR REPLACE FUNCTION classes_with_subclasses(class_ids TEXT[]) RETURNS TEXT[] LANGUAGE sql STABLE AS $$
      WITH RECURSIVE found(class_id) AS (
        SELECT unnest(class_ids)
        UNION
        SELECT link.subclass_id FROM found JOIN class_links() link ON link.superclass_id = found.class_id
      )
      SELECT COALESCE(array_agg(class_id), ARRAY[]::TEXT[]) FROM found
    $$;
    "#,
    // ── Effective classes: what a node is an instance of, inherited too ─────────────────────────────────────
    // Kept on the node (and indexed), so "every instance of X, subclasses included" is one index lookup
    // (`effective_classes ? X`), not a walk of the class tree per query. Worked out here, never written by people.
    "ALTER TABLE nodes ADD COLUMN IF NOT EXISTS effective_classes JSONB NOT NULL DEFAULT '[]'::jsonb;",
    "CREATE INDEX IF NOT EXISTS idx_nodes_effective_classes ON nodes USING GIN (effective_classes);",
    // The few nodes of no class: they are shown, and shared, with what is above them.
    "CREATE INDEX IF NOT EXISTS idx_nodes_classless ON nodes (id) WHERE classes = '[]'::jsonb;",
    // Up from some classes along the same links as `class_links()`, starting from them (indexed lookups only).
    // Their own classes first, as given, then the inherited ones by id.
    r#"
    CREATE OR REPLACE FUNCTION classes_with_superclasses(class_ids TEXT[]) RETURNS TEXT[] LANGUAGE sql STABLE AS $$
      WITH RECURSIVE found(class_id) AS (
        SELECT unnest(class_ids)
        UNION
        SELECT link.superclass_id FROM found
        JOIN (
          SELECT row_id AS subclass_id, item_id AS superclass_id FROM many_to_many_assignments
          WHERE table_id = 'nodes' AND field_id IN ('superclasses', 'part_of')
          UNION ALL
          SELECT item_id, row_id FROM many_to_many_assignments WHERE table_id = 'nodes' AND field_id = 'parent_child'
        ) link ON link.subclass_id = found.class_id
        JOIN nodes subclass ON subclass.id = link.subclass_id AND subclass.classes ? 'classes' AND subclass.when_deleted IS NULL
        JOIN nodes superclass ON superclass.id = link.superclass_id AND superclass.classes ? 'classes' AND superclass.when_deleted IS NULL
      )
      SELECT class_ids || COALESCE(array_agg(DISTINCT class_id ORDER BY class_id) FILTER (WHERE NOT class_id = ANY(class_ids)), ARRAY[]::TEXT[])
      FROM found
    $$;
    "#,
    r#"
    CREATE OR REPLACE FUNCTION node_effective_classes(classes JSONB) RETURNS JSONB LANGUAGE sql STABLE AS $$
      SELECT to_jsonb(classes_with_superclasses(ARRAY(
        SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(classes) = 'array' THEN classes ELSE '[]'::jsonb END)
      )))
    $$;
    "#,
    // After class `changed_class_id` gained or lost a superclass (or was deleted, restored, or made or unmade a
    // class): every node that was, or now is, an instance of it works its classes out again. Nodes with the same
    // classes share one working-out.
    r#"
    CREATE OR REPLACE FUNCTION refresh_effective_classes_of(changed_class_id TEXT) RETURNS void LANGUAGE sql AS $$
      WITH affected AS (
        SELECT id, classes FROM nodes
        WHERE effective_classes ? changed_class_id
           OR effective_classes ?| (SELECT classes_with_subclasses(ARRAY[changed_class_id]))
      ), worked_out AS (
        SELECT classes, node_effective_classes(classes) AS effective FROM (SELECT DISTINCT classes FROM affected) sets
      )
      UPDATE nodes SET effective_classes = worked_out.effective
      FROM affected JOIN worked_out ON worked_out.classes = affected.classes
      WHERE nodes.id = affected.id AND nodes.effective_classes IS DISTINCT FROM worked_out.effective
    $$;
    "#,
    r#"
    CREATE OR REPLACE FUNCTION set_node_effective_classes() RETURNS TRIGGER LANGUAGE plpgsql AS $$
    BEGIN
      NEW.effective_classes := node_effective_classes(NEW.classes);
      RETURN NEW;
    END;
    $$;
    "#,
    "CREATE OR REPLACE TRIGGER trg_nodes_effective_classes BEFORE INSERT OR UPDATE OF classes ON nodes \
     FOR EACH ROW EXECUTE FUNCTION set_node_effective_classes();",
    // A class deleted, restored, made a class or no longer one (or gone for good): its instances follow.
    r#"
    CREATE OR REPLACE FUNCTION refresh_effective_classes_on_class_change() RETURNS TRIGGER LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF OLD.classes ? 'classes' THEN PERFORM refresh_effective_classes_of(OLD.id); END IF;
      ELSIF (OLD.classes ? 'classes') <> (NEW.classes ? 'classes')
         OR (NEW.classes ? 'classes' AND OLD.when_deleted IS DISTINCT FROM NEW.when_deleted) THEN
        PERFORM refresh_effective_classes_of(NEW.id);
      END IF;
      RETURN NULL;
    END;
    $$;
    "#,
    "CREATE OR REPLACE TRIGGER trg_nodes_class_change AFTER UPDATE OF classes, when_deleted OR DELETE ON nodes \
     FOR EACH ROW EXECUTE FUNCTION refresh_effective_classes_on_class_change();",
    // A link between classes added or removed (superclass, "part of", nesting in the classes tree).
    r#"
    CREATE OR REPLACE FUNCTION refresh_effective_classes_on_link() RETURNS TRIGGER LANGUAGE plpgsql AS $$
    DECLARE
      link many_to_many_assignments%ROWTYPE;
      subclass_id TEXT;
    BEGIN
      IF TG_OP = 'DELETE' THEN link := OLD; ELSE link := NEW; END IF;
      IF link.table_id <> 'nodes' OR link.field_id NOT IN ('superclasses', 'part_of', 'parent_child') THEN
        RETURN NULL;
      END IF;
      subclass_id := CASE WHEN link.field_id = 'parent_child' THEN link.item_id ELSE link.row_id END;
      IF EXISTS (SELECT 1 FROM nodes WHERE id = subclass_id AND classes ? 'classes') THEN
        PERFORM refresh_effective_classes_of(subclass_id);
      END IF;
      RETURN NULL;
    END;
    $$;
    "#,
    "CREATE OR REPLACE TRIGGER trg_mma_effective_classes AFTER INSERT OR DELETE ON many_to_many_assignments \
     FOR EACH ROW EXECUTE FUNCTION refresh_effective_classes_on_link();",
    // Nodes from before (or any the triggers missed): worked out once per distinct set of classes.
    r#"
    WITH worked_out AS (
      SELECT classes, node_effective_classes(classes) AS effective
      FROM (SELECT DISTINCT classes FROM nodes WHERE effective_classes = '[]'::jsonb AND classes <> '[]'::jsonb) sets
    )
    UPDATE nodes SET effective_classes = worked_out.effective
    FROM worked_out WHERE nodes.classes = worked_out.classes AND nodes.effective_classes = '[]'::jsonb
    "#,
    // The classes / views a column belongs to: the tops of the column tree above it.
    r#"
    CREATE OR REPLACE FUNCTION column_owners(column_id TEXT) RETURNS TEXT[] LANGUAGE sql STABLE AS $$
      WITH RECURSIVE above(id) AS (
        SELECT column_id
        UNION
        SELECT m.row_id FROM above
        JOIN many_to_many_assignments m ON m.table_id = 'columns' AND m.field_id = 'parent_child' AND m.item_id = above.id
      )
      SELECT COALESCE(array_agg(above.id ORDER BY above.id), ARRAY[]::TEXT[]) FROM above
      WHERE NOT EXISTS (SELECT 1 FROM columns c WHERE c.id = above.id)
    $$;
    "#,
];
// Builtin column seeding has moved to seed::upload_to_structable, which uses the DataStore trait.
