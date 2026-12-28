//! A store in memory, and a page listening to it.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use tokio::sync::broadcast;

use super::super::listen::Listener;
use super::super::*;
use crate::access::{Access, AccessLevel, ClassTree, Links, NodePlace, NodePlaces, SharedTable, Sharing, TABLES_REGISTRY};

/// What is wrong when a node is written that is not there any more.
#[derive(Debug)]
struct Gone;

impl std::fmt::Display for Gone {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("it was deleted")
    }
}

impl std::error::Error for Gone {}

#[derive(Clone, Default)]
pub struct Store {
    announcer: Announcer,
    world: Arc<Mutex<World>>,
}

#[derive(Default)]
struct World {
    tables: HashMap<String, SharedTable>,
    /// The classes of each node.
    nodes: HashMap<String, Vec<String>>,
    /// (parent, child)
    children: Vec<(String, String)>,
    values: HashMap<String, serde_json::Value>,
    remarks: HashMap<String, Remark>,
    done: Vec<String>,
    unreachable: bool,
    /// It takes what it is asked and never answers.
    silent: bool,
    lose_after_next_write: bool,
}

impl World {
    fn places(&self) -> NodePlaces {
        let parents_of = |id: &str| self.children.iter().filter(|(_, child)| child == id).map(|(parent, _)| parent.clone()).collect();
        let place = |(id, classes): (&String, &Vec<String>)| {
            (id.clone(), NodePlace { effective_classes: classes.clone(), classless: classes.is_empty(), parent_ids: parents_of(id) })
        };
        self.nodes.iter().map(place).collect()
    }

    fn list_of_children(&self, parent_id: &str) -> Vec<String> {
        self.children.iter().filter(|(parent, _)| parent == parent_id).map(|(_, child)| child.clone()).collect()
    }
}

impl Store {
    fn world(&self) -> anyhow::Result<std::sync::MutexGuard<'_, World>> {
        let world = self.world.lock().unwrap();
        if world.unreachable { Err(anyhow::anyhow!("no connection to the database")) } else { Ok(world) }
    }

    fn write(&self, what: String) -> anyhow::Result<std::sync::MutexGuard<'_, World>> {
        self.note(what)?;
        Ok(self.world.lock().unwrap())
    }

    fn note(&self, what: String) -> anyhow::Result<()> {
        let mut world = self.world()?;
        world.done.push(what);
        world.unreachable = std::mem::take(&mut world.lose_after_next_write);
        Ok(())
    }

    pub fn add_table(&self, id: &str, grants: &[(&str, AccessLevel)]) {
        let grants = grants.iter().map(|(principal, level)| (principal.to_string(), Access::from(*level))).collect();
        let table = SharedTable { class_ids: vec![id.into()], child_class_ids: vec![id.into()], grants, registered: true, ..Default::default() };
        self.world.lock().unwrap().tables.insert(id.into(), table);
    }

    pub fn add_node(&self, id: &str, classes: &[&str]) {
        self.world.lock().unwrap().nodes.insert(id.into(), classes.iter().map(|class_id| class_id.to_string()).collect());
    }

    /// What was written since this was asked last.
    pub fn done(&self) -> Vec<String> {
        std::mem::take(&mut self.world.lock().unwrap().done)
    }

    pub fn values_of(&self, row_id: &str) -> serde_json::Value {
        self.world.lock().unwrap().values[row_id].clone()
    }

    pub fn set_silent(&self) {
        self.world.lock().unwrap().silent = true;
    }

    pub fn set_unreachable(&self, unreachable: bool) {
        self.world.lock().unwrap().unreachable = unreachable;
    }

    pub fn lose_after_next_write(&self) {
        self.world.lock().unwrap().lose_after_next_write = true;
    }
}

#[async_trait]
impl SyncBackend for Store {
    async fn list_flags(&self) -> anyhow::Result<Vec<Flag>> { Ok(vec![]) }
    async fn list_remarks(&self) -> anyhow::Result<Vec<Remark>> { Ok(vec![]) }
    async fn list_hidden_rows(&self) -> anyhow::Result<Vec<HiddenRow>> { Ok(vec![]) }
    async fn list_hidden_columns(&self) -> anyhow::Result<Vec<HiddenCol>> { Ok(vec![]) }
    async fn list_custom_columns(&self, _: &str) -> anyhow::Result<Vec<CustomCol>> { Ok(vec![]) }
    async fn list_repos(&self, _: ListReposRequest) -> anyhow::Result<PagedRepos> { Ok(PagedRepos::default()) }

    async fn upsert_flag(&self, id: &str, key: &str, color: &str) -> anyhow::Result<Flag> {
        Ok(Flag { id: id.into(), key: key.into(), color: color.into() })
    }
    async fn delete_flag(&self, _: &str) -> anyhow::Result<()> { Ok(()) }
    async fn upsert_remark(&self, op: UpsertRemarkOp) -> anyhow::Result<Remark> {
        let mut world = self.write(format!("remark {}", op.id))?;
        let who_created = world.remarks.get(&op.id).map(|stored| stored.who_created.clone()).or(current_actor().map(|actor| actor.user_id)).unwrap_or_default();
        let remark = Remark { id: op.id, body: op.body, kind: op.kind, targets: op.targets, user_ids_can_read: op.user_ids_can_read, who_created, ..Default::default() };
        world.remarks.insert(remark.id.clone(), remark.clone());
        Ok(remark)
    }
    async fn delete_remark(&self, id: &str) -> anyhow::Result<()> {
        self.write(format!("no remark {id}"))?.remarks.remove(id);
        Ok(())
    }
    async fn add_hidden_row(&self, id: &str, row_id: &str) -> anyhow::Result<HiddenRow> { Ok(HiddenRow { id: id.into(), row_id: row_id.into() }) }
    async fn remove_hidden_row(&self, _: &str) -> anyhow::Result<()> { Ok(()) }
    async fn add_hidden_col(&self, id: &str, column_id: &str) -> anyhow::Result<HiddenCol> { Ok(HiddenCol { id: id.into(), column_id: column_id.into() }) }
    async fn remove_hidden_col(&self, _: &str) -> anyhow::Result<()> { Ok(()) }
    async fn create_custom_col(&self, _: &str, id: &str, _: CreateCustomColOp) -> anyhow::Result<CustomCol> { Ok(CustomCol { id: id.into(), ..Default::default() }) }
    async fn delete_custom_col(&self, _: &str) -> anyhow::Result<()> { Ok(()) }
    async fn create_row_class(&self, op: CreateRowClassOp) -> anyhow::Result<RowClass> { Ok(RowClass { id: op.id, table_id: op.table_id, name: op.name, color: op.color }) }
    async fn delete_row_class(&self, _: &str, _: &str) -> anyhow::Result<()> { Ok(()) }

    async fn set_many_to_many(&self, op: SetManyToManyOp) -> anyhow::Result<ManyToManyValue> {
        let mut world = self.write(format!("list {}.{}", op.row_id, op.field_id))?;
        if op.field_id == "classes" {
            world.nodes.insert(op.row_id.clone(), op.item_ids.clone());
        }
        Ok(ManyToManyValue { table_id: op.table_id, row_id: op.row_id, field_id: op.field_id, item_ids: op.item_ids })
    }
    async fn create_row(&self, op: CreateRowOp) -> anyhow::Result<serde_json::Value> {
        let mut world = self.write(format!("create {}", op.row_id))?;
        let values: serde_json::Value = serde_json::from_str(&op.values_json)?;
        if op.table_id == TABLES_REGISTRY {
            let table = world.tables.entry(op.row_id.clone()).or_default();
            (table.class_ids, table.child_class_ids, table.registered) = (vec![op.row_id.clone()], vec![op.row_id.clone()], true);
        } else {
            let classes = values["classes"].as_array().into_iter().flatten().filter_map(|id| id.as_str().map(str::to_string)).collect();
            world.nodes.insert(op.row_id.clone(), classes);
        }
        world.values.insert(op.row_id.clone(), values);
        Ok(serde_json::json!({ "id": op.row_id, "who_created": current_actor().map(|actor| actor.user_id) }))
    }
    async fn delete_row(&self, _: &str, _: &str) -> anyhow::Result<()> { Ok(()) }
    async fn place_row(&self, _: PlaceRowOp) -> anyhow::Result<String> { Ok("80".into()) }
    async fn restore_row(&self, _: &str, row_id: &str) -> anyhow::Result<serde_json::Value> { Ok(serde_json::json!({ "id": row_id })) }
    async fn touch_row(&self, _: &str, row_id: &str, when: &str) -> anyhow::Result<String> {
        self.note(format!("touch {row_id}"))?;
        Ok(when.to_string())
    }
    async fn patch_cell(&self, op: PatchCellOp, _: &str) -> anyhow::Result<CellWriteResult> {
        if op.row_id == "gone" {
            return Err(anyhow::Error::new(Gone).context("patch_cell"));
        }
        self.note(format!("cell {}.{}", op.row_id, op.col_id))?;
        Ok(CellWriteResult::Written)
    }
    async fn move_relation_item(&self, _: MoveRelationItemOp, _: &str) -> anyhow::Result<(bool, Vec<ManyToManyValue>)> { Ok((true, vec![])) }
    async fn set_matrix_cell(&self, _: SetMatrixCellOp) -> anyhow::Result<()> { Ok(()) }
    async fn place_relation_item(&self, op: PlaceRelationItemOp) -> anyhow::Result<ManyToManyValue> {
        let mut world = self.write(format!("place {} under {}", op.item_id, op.row_id))?;
        world.children.push((op.row_id.clone(), op.item_id));
        let item_ids = world.list_of_children(&op.row_id);
        Ok(ManyToManyValue { table_id: op.table_id, row_id: op.row_id, field_id: op.field_id, item_ids })
    }
    async fn remove_relation_item(&self, op: RemoveRelationItemOp) -> anyhow::Result<ManyToManyValue> {
        Ok(ManyToManyValue { table_id: op.table_id, row_id: op.row_id, field_id: op.field_id, item_ids: vec![] })
    }

    async fn granted(&self, principals: &[String], links: &Links) -> anyhow::Result<Arc<Granted>> {
        if self.world.lock().unwrap().silent {
            std::future::pending::<()>().await;
        }
        let tables = self.world()?.tables.clone();
        let sharing = Sharing::new(tables, HashMap::new(), ClassTree::default(), HashMap::new());
        Ok(Arc::new(Granted::new(Arc::new(sharing), principals, links, Default::default())))
    }
    async fn places(&self, _: &Asked) -> anyhow::Result<Arc<Places>> {
        // Looked up in a database: whoever waits for it may be gone meanwhile.
        tokio::task::yield_now().await;
        Ok(Arc::new(Places { nodes: self.world()?.places(), ..Default::default() }))
    }
    async fn stored_remark(&self, id: &str) -> anyhow::Result<Option<Remark>> {
        Ok(self.world()?.remarks.get(id).cloned())
    }
    async fn stored_grants(&self, table_id: &str, row_id: &str) -> anyhow::Result<Vec<StoredGrant>> {
        let world = self.world()?;
        let grants = world.tables.get(row_id).into_iter().flat_map(|table| &table.grants);
        Ok(grants.map(|(principal, access)| StoredGrant { table_id: table_id.into(), row_id: row_id.into(), principal: principal.clone(), access: *access, given_by: None }).collect())
    }
    async fn set_node_grant(&self, op: SetNodeGrantOp, _: &str) -> anyhow::Result<SetNodeGrantOp> {
        let mut world = self.write(format!("grant {} {} {}", op.row_id, op.principal, op.level))?;
        let grants = &mut world.tables.entry(op.row_id.clone()).or_default().grants;
        match AccessLevel::parse(&op.level) {
            Some(level) => grants.insert(op.principal.clone(), level.into()),
            None => grants.remove(&op.principal),
        };
        Ok(op)
    }

    fn announcer(&self) -> &Announcer {
        &self.announcer
    }

    fn definite_refusal(&self, error: &anyhow::Error) -> Option<String> {
        error.downcast_ref::<Gone>().map(Gone::to_string)
    }
}

/// A page someone has open.
pub struct Page {
    listener: Listener<Store>,
    happened: broadcast::Receiver<Arc<Announced>>,
}

impl Page {
    pub fn new(listener: Listener<Store>, happened: broadcast::Receiver<Arc<Announced>>) -> Self {
        Self { listener, happened }
    }

    /// What it was told since this was asked last, in short.
    pub async fn hears(&mut self) -> Vec<String> {
        let mut told = Vec::new();
        while let Ok(announced) = self.happened.try_recv() {
            told.extend(self.listener.hear(&announced).await.into_iter().map(in_short));
        }
        told
    }

    /// What it is told when it is looked up what its person has now.
    pub async fn looks_again(&mut self) -> Vec<String> {
        self.listener.look_again().await.into_iter().map(in_short).collect()
    }
}

fn in_short(event: ServerEvent) -> String {
    use server_event::Payload;
    match event.payload.unwrap() {
        Payload::CellValue(cell) => format!("cell {}.{}", cell.row_id, cell.col_id),
        Payload::RowCreated(row) => format!("created {}{}", row.row_id, if row.row_json.contains("who_created") { " by" } else { "" }),
        Payload::ManyToMany(list) => list.data.map(|list| format!("list {}.{}", list.row_id, list.field_id)).unwrap(),
        Payload::HiddenRow(hidden) => format!("hidden row {}", hidden.data.unwrap().row_id),
        Payload::Remark(RemarkEvent { kind: 0, data: Some(remark) }) => format!("remark {} '{}' by {}", remark.id, remark.body, remark.who_created),
        Payload::Remark(RemarkEvent { data: Some(remark), .. }) => format!("no remark {}", remark.id),
        Payload::NodeGrant(grant) => format!("access of {} to {}: {}", grant.principal, grant.row_id, grant.level),
        Payload::Presence(presence) => format!("presence of {} on {}", presence.user_id, presence.row_id),
        Payload::Resync(what) if !what.table_id.is_empty() => format!("resync {}", what.table_id),
        Payload::Resync(_) => "resync".to_string(),
        Payload::Heartbeat(_) => "heartbeat".to_string(),
        other => format!("{other:?}"),
    }
}
