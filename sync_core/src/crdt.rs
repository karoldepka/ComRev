//! CRDT spike: what Loro (a Rust CRDT library that also runs in the browser as WASM) gives the outline and
//! cell text, checked against the conflict cases of `backend_rs/src/store/tests_sync.rs`.
//!
//! - The outline is a movable tree: concurrent moves of different nodes compose (C › A › B), concurrent moves
//!   of one node end with it in one place on every device, and moves that would make a cycle are dropped
//!   the same way everywhere.
//! - A cell's text is collaborative text: two devices typing in the same note keep both their words (today
//!   the later whole value wins and the other's words are lost).
//! - Devices exchange updates; applying them in any order, or twice, gives the same document, so two
//!   databases holding the same updates hold the same data, and repair is "send what the other lacks".
//!
//! Limit found: a tree node has ONE parent. Our nodes can be under several parents (a node listed in two
//! places); with Loro that would be a primary place in the tree plus references (mirrors) elsewhere.
//!
//!   cargo test --features crdt crdt

use loro::{ExportMode, LoroDoc, LoroResult, TreeID, TreeParentId};

/// One device's copy of an outline (its nodes keyed by our ids, in a movable tree) and of its cells' text.
pub struct Outline {
    doc: LoroDoc,
}

const TREE: &str = "outline";
const NODE_ID: &str = "id";

impl Outline {
    pub fn new(device: u64) -> LoroResult<Self> {
        let doc = LoroDoc::new();
        doc.set_peer_id(device)?;
        doc.get_tree(TREE).enable_fractional_index(0);
        Ok(Self { doc })
    }

    fn tree(&self) -> loro::LoroTree {
        self.doc.get_tree(TREE)
    }

    fn tree_id(&self, node: &str) -> Option<TreeID> {
        let tree = self.tree();
        tree.nodes().into_iter().find(|tree_id| {
            tree.get_meta(*tree_id)
                .ok()
                .and_then(|meta| meta.get(NODE_ID))
                .and_then(|value| value.into_value().ok())
                .and_then(|value| value.into_string().ok())
                .is_some_and(|id| id.as_str() == node)
        })
    }

    fn node_id(&self, tree_id: TreeID) -> String {
        self.tree()
            .get_meta(tree_id)
            .ok()
            .and_then(|meta| meta.get(NODE_ID))
            .and_then(|value| value.into_value().ok())
            .and_then(|value| value.into_string().ok())
            .map(|id| id.to_string())
            .unwrap_or_default()
    }

    /// A new node `node` under `parent` (None: top level), last.
    pub fn create(&self, node: &str, parent: Option<&str>) -> LoroResult<()> {
        let parent = parent.and_then(|parent| self.tree_id(parent));
        let tree_id = self.tree().create(parent)?;
        self.tree().get_meta(tree_id)?.insert(NODE_ID, node)?;
        self.doc.commit();
        Ok(())
    }

    /// Moves `node` under `parent` (None: top level), last.
    pub fn move_into(
        &self,
        node: &str,
        parent: Option<&str>,
    ) -> LoroResult<()> {
        let target = self.tree_id(node).expect("node exists");
        let parent = parent.and_then(|parent| self.tree_id(parent));
        self.tree().mov(target, parent)?;
        self.doc.commit();
        Ok(())
    }

    /// The node's parent (None: top level).
    pub fn parent(&self, node: &str) -> Option<String> {
        match self.tree().parent(self.tree_id(node)?)? {
            TreeParentId::Node(parent) => Some(self.node_id(parent)),
            _ => None,
        }
    }

    pub fn children(&self, node: &str) -> Vec<String> {
        let parent = self
            .tree_id(node)
            .map(TreeParentId::Node)
            .unwrap_or(TreeParentId::Root);
        self.tree()
            .children(parent)
            .unwrap_or_default()
            .into_iter()
            .map(|child| self.node_id(child))
            .collect()
    }

    /// Inserts `text` into the cell's text at `index` (characters).
    pub fn type_into(
        &self,
        node: &str,
        column: &str,
        index: usize,
        text: &str,
    ) -> LoroResult<()> {
        self.doc
            .get_text(format!("{node}/{column}"))
            .insert(index, text)?;
        self.doc.commit();
        Ok(())
    }

    pub fn text(&self, node: &str, column: &str) -> String {
        self.doc.get_text(format!("{node}/{column}")).to_string()
    }

    /// Everything this device has, to send to another (a server, a database, a device).
    pub fn updates(&self) -> Vec<u8> {
        self.doc.export(ExportMode::all_updates()).expect("exports")
    }

    /// Takes in another copy's updates (any order, any number of times).
    pub fn receive(&self, updates: &[u8]) -> LoroResult<()> {
        self.doc.import(updates)?;
        Ok(())
    }

    /// The whole document, to compare copies.
    pub fn state(&self) -> String {
        format!("{:?}", self.doc.get_deep_value())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two devices that start from the same outline (made on `a`, sent to `b`).
    fn two_devices(nodes: &[&str]) -> (Outline, Outline) {
        let (a, b) = (Outline::new(1).unwrap(), Outline::new(2).unwrap());
        for node in nodes {
            a.create(node, None).unwrap();
        }
        b.receive(&a.updates()).unwrap();
        (a, b)
    }

    fn exchange(a: &Outline, b: &Outline) {
        let (from_a, from_b) = (a.updates(), b.updates());
        b.receive(&from_a).unwrap();
        a.receive(&from_b).unwrap();
    }

    /// No node is inside itself: walking up from any node reaches the top.
    fn assert_no_cycle(outline: &Outline, nodes: &[&str]) {
        for node in nodes {
            let mut current = Some(node.to_string());
            for _ in 0..=nodes.len() {
                current = current.and_then(|node| outline.parent(&node));
            }
            assert!(current.is_none(), "{node} is in a cycle");
        }
    }

    #[test]
    fn crdt_moves_of_different_nodes_both_stand() {
        let (laptop, phone) = two_devices(&["a", "b", "c"]);
        laptop.move_into("b", Some("a")).unwrap();
        phone.move_into("a", Some("c")).unwrap(); // offline meanwhile
        exchange(&laptop, &phone);
        for outline in [&laptop, &phone] {
            assert_eq!(outline.children("c"), vec!["a"]);
            assert_eq!(outline.children("a"), vec!["b"]);
            assert_eq!(outline.parent("c"), None, "C › A › B");
        }
        assert_eq!(laptop.state(), phone.state());
    }

    #[test]
    fn crdt_concurrent_moves_of_one_node_end_in_one_place() {
        let (laptop, phone) = two_devices(&["x", "b", "c"]);
        laptop.move_into("x", Some("b")).unwrap();
        phone.move_into("x", Some("c")).unwrap();
        exchange(&laptop, &phone);
        let place = laptop.parent("x");
        assert!(
            place.as_deref() == Some("b") || place.as_deref() == Some("c"),
            "{place:?}"
        );
        assert_eq!(phone.parent("x"), place, "the same place on both");
        let listed = ["b", "c"]
            .iter()
            .filter(|parent| laptop.children(parent).contains(&"x".to_string()))
            .count();
        assert_eq!(listed, 1, "under one parent, not both");
    }

    #[test]
    fn crdt_moves_that_would_make_a_cycle_leave_none() {
        let (laptop, phone) = two_devices(&["a", "b"]);
        laptop.move_into("b", Some("a")).unwrap();
        phone.move_into("a", Some("b")).unwrap();
        exchange(&laptop, &phone);
        assert_no_cycle(&laptop, &["a", "b"]);
        assert_eq!(laptop.state(), phone.state());
    }

    #[test]
    fn crdt_two_devices_typing_in_one_note_keep_both() {
        let (laptop, phone) = two_devices(&["plan"]);
        laptop.type_into("plan", "notes", 0, "Buy milk").unwrap();
        phone.receive(&laptop.updates()).unwrap();
        laptop.type_into("plan", "notes", 0, "Today: ").unwrap();
        phone.type_into("plan", "notes", 8, " and bread").unwrap(); // offline meanwhile
        exchange(&laptop, &phone);
        assert_eq!(laptop.text("plan", "notes"), "Today: Buy milk and bread");
        assert_eq!(phone.text("plan", "notes"), laptop.text("plan", "notes"));
    }

    /// Two databases (or devices) that got the same updates in different orders, some twice, hold the same.
    #[test]
    fn crdt_updates_in_any_order_or_twice_give_the_same_outline() {
        let (laptop, phone) = two_devices(&["a", "b", "c", "d"]);
        let tablet = Outline::new(3).unwrap();
        tablet.receive(&laptop.updates()).unwrap();
        laptop.move_into("b", Some("a")).unwrap();
        phone.move_into("a", Some("c")).unwrap();
        tablet.move_into("c", Some("d")).unwrap();
        tablet
            .type_into("d", "notes", 0, "from the tablet")
            .unwrap();
        let updates = [laptop.updates(), phone.updates(), tablet.updates()];
        let (supabase, neon) =
            (Outline::new(10).unwrap(), Outline::new(11).unwrap());
        for index in [0, 1, 2] {
            supabase.receive(&updates[index]).unwrap();
        }
        for index in [2, 0, 2, 1, 0] {
            neon.receive(&updates[index]).unwrap();
        }
        assert_eq!(supabase.state(), neon.state());
        assert_eq!(neon.parent("c").as_deref(), Some("d"));
        assert_eq!(neon.parent("a").as_deref(), Some("c"));
        assert_eq!(neon.parent("b").as_deref(), Some("a"));
        eprintln!(
            "updates for 4 nodes, 3 moves and a note: {} bytes",
            updates.iter().map(Vec::len).sum::<usize>()
        );
    }
}

/// Uses the tree, text and update paths from JavaScript, so a WASM build measures what Loro really costs.
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn crdt_probe(note: &str) -> usize {
    let (laptop, phone) = (
        Outline::new(1).expect("device"),
        Outline::new(2).expect("device"),
    );
    laptop.create("a", None).expect("creates");
    laptop.create("b", None).expect("creates");
    phone.receive(&laptop.updates()).expect("receives");
    laptop.move_into("b", Some("a")).expect("moves");
    phone.type_into("a", "notes", 0, note).expect("types");
    laptop.receive(&phone.updates()).expect("receives");
    laptop.updates().len()
        + laptop.children("a").len()
        + laptop.text("a", "notes").len()
}
