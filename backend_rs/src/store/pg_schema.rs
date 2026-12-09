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
      IF NEW.when_last_modified IS NOT DISTINCT FROM OLD.when_last_modified
         AND (to_jsonb(NEW) - 'when_last_modified' - 'when_created' - 'who_created' - 'modify_count')
             IS DISTINCT FROM (to_jsonb(OLD) - 'when_last_modified' - 'when_created' - 'who_created' - 'modify_count') THEN
        NEW.when_last_modified := NOW();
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
    r#"
    CREATE TABLE IF NOT EXISTS custom_columns (
      id TEXT PRIMARY KEY,
      title TEXT,
      label TEXT,
      description TEXT,
      expression TEXT,
      position_before TEXT,
      position_after TEXT,
      read_only BOOLEAN NOT NULL DEFAULT false,
      is_frozen BOOLEAN NOT NULL DEFAULT false,
      is_group BOOLEAN NOT NULL DEFAULT false,
      parent_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
      source_path TEXT[],
      types TEXT[] NOT NULL DEFAULT ARRAY['text'],
      data_types TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
      who_created TEXT,
      when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      who_last_modified TEXT,
      when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      modify_count INTEGER NOT NULL DEFAULT 0
    );
    "#,
    "ALTER TABLE custom_columns DROP COLUMN IF EXISTS name;",
    r#"
    ALTER TABLE custom_columns
      ADD COLUMN IF NOT EXISTS title TEXT,
      ADD COLUMN IF NOT EXISTS label TEXT,
      ADD COLUMN IF NOT EXISTS description TEXT,
      ADD COLUMN IF NOT EXISTS expression TEXT,
      ADD COLUMN IF NOT EXISTS position_before TEXT,
      ADD COLUMN IF NOT EXISTS position_after TEXT,
      ADD COLUMN IF NOT EXISTS read_only BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS is_frozen BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS is_group BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS parent_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
      ADD COLUMN IF NOT EXISTS source_path TEXT[],
      ADD COLUMN IF NOT EXISTS types TEXT[] NOT NULL DEFAULT ARRAY['text'],
      ADD COLUMN IF NOT EXISTS data_types TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
      ADD COLUMN IF NOT EXISTS who_created TEXT,
      ADD COLUMN IF NOT EXISTS when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      ADD COLUMN IF NOT EXISTS who_last_modified TEXT,
      ADD COLUMN IF NOT EXISTS when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      ADD COLUMN IF NOT EXISTS modify_count INTEGER NOT NULL DEFAULT 0;
    "#,
    "ALTER TABLE custom_columns DROP CONSTRAINT IF EXISTS custom_columns_types_check;",
    r#"
    ALTER TABLE custom_columns ADD CONSTRAINT custom_columns_types_check
      CHECK (types <@ ARRAY['text','integer','bigint','numeric','boolean','url','array','jsonb','timestamptz','rating']::TEXT[] AND array_length(types, 1) > 0);
    "#,
    "ALTER TABLE custom_columns DROP CONSTRAINT IF EXISTS custom_columns_data_types_check;",
    r#"
    ALTER TABLE custom_columns ADD CONSTRAINT custom_columns_data_types_check
      CHECK (data_types <@ ARRAY['numeric','text','categorical','boolean']::TEXT[]);
    "#,
    "DROP TRIGGER IF EXISTS trg_custom_columns_when_last_modified ON custom_columns;",
    "CREATE TRIGGER trg_custom_columns_when_last_modified BEFORE UPDATE ON custom_columns FOR EACH ROW EXECUTE FUNCTION set_when_last_modified();",
    "CREATE INDEX IF NOT EXISTS idx_custom_columns_parent_ids ON custom_columns USING gin(parent_ids);",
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
    // Edit history: what each edit touched (from its payload, see ops_log::edit_targets), for the history views.
    "ALTER TABLE operations_log ADD COLUMN IF NOT EXISTS table_id TEXT, ADD COLUMN IF NOT EXISTS row_id TEXT, ADD COLUMN IF NOT EXISTS column_id TEXT, ADD COLUMN IF NOT EXISTS node_ids TEXT[] NOT NULL DEFAULT '{}';",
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
    CREATE TABLE IF NOT EXISTS table_custom_columns (
      table_id TEXT NOT NULL,
      column_id TEXT NOT NULL REFERENCES custom_columns(id) ON DELETE CASCADE,
      position_before TEXT,
      position_after TEXT,
      is_frozen BOOLEAN NOT NULL DEFAULT false,
      who_created TEXT,
      when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      who_last_modified TEXT,
      when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      modify_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (table_id, column_id)
    );
    "#,
    "ALTER TABLE table_custom_columns ADD COLUMN IF NOT EXISTS position_before TEXT, ADD COLUMN IF NOT EXISTS position_after TEXT, ADD COLUMN IF NOT EXISTS is_frozen BOOLEAN NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS who_created TEXT, ADD COLUMN IF NOT EXISTS when_created TIMESTAMPTZ NOT NULL DEFAULT NOW(), ADD COLUMN IF NOT EXISTS who_last_modified TEXT, ADD COLUMN IF NOT EXISTS when_last_modified TIMESTAMPTZ NOT NULL DEFAULT NOW(), ADD COLUMN IF NOT EXISTS modify_count INTEGER NOT NULL DEFAULT 0;",
    "DROP TRIGGER IF EXISTS trg_table_custom_columns_when_last_modified ON table_custom_columns;",
    "CREATE TRIGGER trg_table_custom_columns_when_last_modified BEFORE UPDATE ON table_custom_columns FOR EACH ROW EXECUTE FUNCTION set_when_last_modified();",
    "CREATE INDEX IF NOT EXISTS idx_table_custom_columns_column_id ON table_custom_columns (column_id);",
    r#"
    DO $$
    DECLARE
      t TEXT;
    BEGIN
      FOREACH t IN ARRAY ARRAY['remarks','remark_targets','custom_columns','cell_flags','hidden_rows','hidden_columns','operations_log','tables','table_custom_columns'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
      END LOOP;
    END $$;
    "#,
    // Ensure Supabase JWT roles exist so RLS policies compile on plain Postgres (Neon, local dev).
    // On real Supabase these roles already exist; the DO block is a no-op there.
    r#"
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
      END IF;
    END $$;
    "#,
    "DROP POLICY IF EXISTS remarks_public_read ON remarks;",
    "DROP POLICY IF EXISTS remark_targets_public_read ON remark_targets;",
    "DROP POLICY IF EXISTS custom_cols_public_read ON custom_columns;",
    "DROP POLICY IF EXISTS custom_cols_auth_write ON custom_columns;",
    "DROP POLICY IF EXISTS flags_public_read ON cell_flags;",
    "DROP POLICY IF EXISTS hidden_rows_public_read ON hidden_rows;",
    "DROP POLICY IF EXISTS hidden_cols_public_read ON hidden_columns;",
    "DROP POLICY IF EXISTS ops_log_public_read ON operations_log;",
    "DROP POLICY IF EXISTS tables_public_read ON tables;",
    "DROP POLICY IF EXISTS tables_auth_write ON tables;",
    "DROP POLICY IF EXISTS table_custom_columns_public_read ON table_custom_columns;",
    "DROP POLICY IF EXISTS table_custom_columns_auth_write ON table_custom_columns;",
    "CREATE POLICY remarks_public_read ON remarks FOR SELECT USING (true);",
    "CREATE POLICY remark_targets_public_read ON remark_targets FOR SELECT USING (true);",
    "CREATE POLICY custom_cols_public_read ON custom_columns FOR SELECT USING (true);",
    "CREATE POLICY custom_cols_auth_write ON custom_columns FOR ALL TO authenticated USING (true) WITH CHECK (true);",
    "CREATE POLICY flags_public_read ON cell_flags FOR SELECT USING (true);",
    "CREATE POLICY hidden_rows_public_read ON hidden_rows FOR SELECT USING (true);",
    "CREATE POLICY hidden_cols_public_read ON hidden_columns FOR SELECT USING (true);",
    "CREATE POLICY ops_log_public_read ON operations_log FOR SELECT USING (true);",
    "CREATE POLICY tables_public_read ON tables FOR SELECT USING (true);",
    "CREATE POLICY tables_auth_write ON tables FOR ALL TO authenticated USING (true) WITH CHECK (true);",
    "CREATE POLICY table_custom_columns_public_read ON table_custom_columns FOR SELECT USING (true);",
    "CREATE POLICY table_custom_columns_auth_write ON table_custom_columns FOR ALL TO authenticated USING (true) WITH CHECK (true);",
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
    "ALTER TABLE custom_columns ADD COLUMN IF NOT EXISTS position_before TEXT;",
    "ALTER TABLE table_custom_columns ADD COLUMN IF NOT EXISTS position_before TEXT;",
    "UPDATE custom_columns SET title = NULL WHERE BTRIM(title) = '';",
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
    "DROP POLICY IF EXISTS row_classes_public_read ON row_classes;",
    "DROP POLICY IF EXISTS row_classes_auth_write ON row_classes;",
    "DROP POLICY IF EXISTS many_to_many_assignments_public_read ON many_to_many_assignments;",
    "DROP POLICY IF EXISTS many_to_many_assignments_auth_write ON many_to_many_assignments;",
    "CREATE POLICY row_classes_public_read ON row_classes FOR SELECT USING (true);",
    "CREATE POLICY row_classes_auth_write ON row_classes FOR ALL TO authenticated USING (true) WITH CHECK (true);",
    "CREATE POLICY many_to_many_assignments_public_read ON many_to_many_assignments FOR SELECT USING (true);",
    "CREATE POLICY many_to_many_assignments_auth_write ON many_to_many_assignments FOR ALL TO authenticated USING (true) WITH CHECK (true);",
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
               id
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
            'ALTER TABLE %I ADD COLUMN IF NOT EXISTS when_deleted TIMESTAMPTZ',
            tbl
          );
          EXECUTE format(
            'CREATE INDEX IF NOT EXISTS %I ON %I (when_deleted) WHERE when_deleted IS NOT NULL',
            'idx_' || t.id || '_when_deleted', tbl
          );
        END IF;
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
    // Reference columns: cell value is a row id of this table.
    "ALTER TABLE custom_columns ADD COLUMN IF NOT EXISTS ref_table_id TEXT;",
    // Reference columns: only rows of these classes (or their subclasses) can be picked.
    "ALTER TABLE custom_columns ADD COLUMN IF NOT EXISTS ref_class_ids TEXT[];",
    // Statements are applied once by their text, so widening the types CHECK needs a new
    // DROP+ADD pair (the leading comment gives them distinct migration ids).
    "-- types check v2: allow reference
     ALTER TABLE custom_columns DROP CONSTRAINT IF EXISTS custom_columns_types_check;",
    r#"-- types check v2: allow reference
    ALTER TABLE custom_columns ADD CONSTRAINT custom_columns_types_check
      CHECK (types <@ ARRAY['text','integer','bigint','numeric','boolean','url','array','jsonb','timestamptz','rating','reference']::TEXT[] AND array_length(types, 1) > 0);
    "#,
    // Must stay after v2 (statements run in order on a fresh DB).
    "-- types check v3: allow file
     ALTER TABLE custom_columns DROP CONSTRAINT IF EXISTS custom_columns_types_check;",
    r#"-- types check v3: allow file
    ALTER TABLE custom_columns ADD CONSTRAINT custom_columns_types_check
      CHECK (types <@ ARRAY['text','integer','bigint','numeric','boolean','url','array','jsonb','timestamptz','rating','reference','file']::TEXT[] AND array_length(types, 1) > 0);
    "#,
    // Child tables: ordered child table ids, same shape as a row's parent_child.
    "ALTER TABLE tables ADD COLUMN IF NOT EXISTS parent_child JSONB NOT NULL DEFAULT '[]'::jsonb;",
    "CREATE INDEX IF NOT EXISTS idx_tables_parent_child ON tables USING GIN (parent_child);",
    // FK from table_custom_columns.table_id → tables(id) prevented crash-recovery replay
    // of custom_column.upsert ops when the parent tables row was already deleted.
    // The upsert_custom_column code already ensures the tables row exists manually, so
    // this FK added no safety beyond what the code already enforces.
    "ALTER TABLE table_custom_columns DROP CONSTRAINT IF EXISTS table_custom_columns_table_id_fkey;",
    // Read access list: every object carries the ids of the users who may read it
    // (empty = no per-user grants). GIN-indexed for `user_ids_can_read @> ARRAY[$user]`.
    r#"
    DO $$
    DECLARE
      tbl TEXT;
    BEGIN
      -- Materialize the names first: altering `tables` while a loop cursor reads it fails.
      FOREACH tbl IN ARRAY
        ARRAY['remarks','custom_columns','cell_flags','hidden_rows','hidden_columns','tables','row_classes','files']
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
    // bytes"); rebuild them on a 256-char prefix, matching pg.rs text_sort_key().
    r#"
    DO $$
    DECLARE
      ix RECORD;
    BEGIN
      FOR ix IN
        SELECT schemaname, indexname, indexdef FROM pg_indexes
        WHERE schemaname = current_schema()
          AND indexname LIKE 'idx_cv_%'
          AND indexdef ~ 'USING btree \(\((.*)\)\)$'
          AND indexdef !~ '::(numeric|timestamp)'
          AND indexdef !~ '(left\(|DESC|ASC)'
      LOOP
        EXECUTE format('DROP INDEX %I.%I', ix.schemaname, ix.indexname);
        EXECUTE regexp_replace(ix.indexdef, 'USING btree \(\((.*)\)\)$', 'USING btree ((left(\1, 256)))');
      END LOOP;
    END $$;
    "#,
    // Relation fields are physical columns; divergence repair once auto-created custom columns for them.
    "DELETE FROM table_custom_columns WHERE column_id IN ('classes', 'parent_child');",
    "DELETE FROM custom_columns WHERE id IN ('classes', 'parent_child');",
    // Must stay after v3 (statements run in order on a fresh DB).
    "-- types check v4: allow matrix
     ALTER TABLE custom_columns DROP CONSTRAINT IF EXISTS custom_columns_types_check;",
    r#"-- types check v4: allow matrix
    ALTER TABLE custom_columns ADD CONSTRAINT custom_columns_types_check
      CHECK (types <@ ARRAY['text','integer','bigint','numeric','boolean','url','array','jsonb','timestamptz','rating','reference','file','matrix']::TEXT[] AND array_length(types, 1) > 0);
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
    // Must stay after v4 (statements run in order on a fresh DB).
    "-- types check v5: allow triangular
     ALTER TABLE custom_columns DROP CONSTRAINT IF EXISTS custom_columns_types_check;",
    r#"-- types check v5: allow triangular
    ALTER TABLE custom_columns ADD CONSTRAINT custom_columns_types_check
      CHECK (types <@ ARRAY['text','integer','bigint','numeric','boolean','url','array','jsonb','timestamptz','rating','reference','file','matrix','triangular']::TEXT[] AND array_length(types, 1) > 0);
    "#,
    // Must stay after v5 (statements run in order on a fresh DB). A regex, because a rating column
    // with N stars lists `rating_max_N` (1..20) among its types; `tristate` marks a yes/no/not-set checkbox.
    "-- types check v6: allow tristate and rating_max_N
     ALTER TABLE custom_columns DROP CONSTRAINT IF EXISTS custom_columns_types_check;",
    r#"-- types check v6: allow tristate and rating_max_N
    ALTER TABLE custom_columns ADD CONSTRAINT custom_columns_types_check
      CHECK (array_length(types, 1) > 0 AND array_to_string(types, ',') ~ '^(?:(?:text|integer|bigint|numeric|boolean|url|array|jsonb|timestamptz|rating|rating_max_(?:[1-9]|1[0-9]|20)|reference|file|matrix|triangular|tristate)(?:,|$))+$');
    "#,
    // Sharing: a principal ("public", "user:<id>", "email:<address>") has a level on a node and everything
    // under it. A whole table is the node (table_id 'tables', row_id = the table's id).
    r#"
    CREATE TABLE IF NOT EXISTS node_grants (
      table_id           TEXT        NOT NULL,
      row_id             TEXT        NOT NULL,
      principal          TEXT        NOT NULL,
      level              TEXT        NOT NULL CHECK (level IN ('view', 'comment', 'edit', 'admin', 'owner')),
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
    // Same numbering as sync_core::access::AccessLevel::rank.
    r#"
    CREATE OR REPLACE FUNCTION access_rank(level TEXT) RETURNS INTEGER LANGUAGE sql IMMUTABLE AS $$
      SELECT CASE level WHEN 'view' THEN 1 WHEN 'comment' THEN 2 WHEN 'edit' THEN 3
                        WHEN 'admin' THEN 4 WHEN 'owner' THEN 5 ELSE 0 END
    $$;
    "#,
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
    r#"
    DELETE FROM node_grants a
    WHERE a.table_id NOT IN ('tables', 'nodes')
      AND EXISTS (
        SELECT 1 FROM node_grants b
        WHERE b.row_id = a.row_id AND b.principal = a.principal
          AND (b.table_id = 'nodes' OR (b.table_id NOT IN ('tables', 'nodes')
               AND (access_rank(b.level), b.ctid) > (access_rank(a.level), a.ctid)))
      );
    "#,
    "UPDATE node_grants SET table_id = 'nodes' WHERE table_id NOT IN ('tables', 'nodes');",
];
// Builtin column seeding has moved to seed::upload_to_structable, which uses the DataStore trait.
