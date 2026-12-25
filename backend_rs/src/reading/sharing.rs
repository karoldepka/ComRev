//! Who has access to a table or a node, for the Share dialog.

use std::collections::BTreeSet;
use std::slice;
use std::sync::Arc;

use anyhow::Result;
use serde::Serialize;
use sync_model::access::{user_id_of, Access, AccessLevel, Accesses, GivenNodes, Granted, Links, Places, Sharing, TABLES_REGISTRY};
use sync_model::permissions::{is_told_of_grant, manages, Subject};

use super::Reading;
use crate::store::Grant;

#[derive(Debug, Serialize)]
pub struct WhoHasAccess {
    /// What the reader may do with it, and the most they may give others.
    pub my_level: AccessLevel,
    pub my_share_up_to: AccessLevel,
    /// Everyone the reader counts as, to mark which grants are theirs.
    pub me: Vec<String>,
    /// What anyone with the link may do.
    pub public_level: AccessLevel,
    /// Those the reader is told of: all, when they manage it.
    pub grants: Vec<ToldGrant>,
}

/// A grant that gives access to the thing asked about.
#[derive(Debug, Serialize)]
pub struct ToldGrant {
    #[serde(flatten)]
    pub grant: Grant,
    /// On something else: a node above it, or a table that shows it.
    pub inherited: bool,
    pub email: Option<String>,
    /// Of who gave it: told only to those who manage it (a stranger with a public link learns nobody's address).
    pub given_by_email: Option<String>,
}

impl Reading {
    /// Of a whole table (without `row_id`), or of one node in it.
    pub async fn who_has_access(&self, table_id: &str, row_id: Option<&str>) -> Result<WhoHasAccess> {
        // A table is a row of the list of tables.
        let (list, id) = row_id.map_or((TABLES_REGISTRY, table_id), |row_id| (table_id, row_id));
        let subject = Subject::of_grant(list, id);
        let (places, public) = tokio::try_join!(self.places(slice::from_ref(&subject)), self.public())?;
        let accesses = self.accesses(&places);
        let mine = subject.access(&accesses);
        if mine.level() < AccessLevel::View {
            return Err(self.unknown_or_hidden(if list == TABLES_REGISTRY { "table" } else { "item" }));
        }
        let through_tables = if list == TABLES_REGISTRY { BTreeSet::new() } else { self.tables_around(table_id, id, &places) };
        let on_it = grants_up_from(list, id, &self.granted.sharing, &places);
        let ids: Vec<String> = on_it.iter().chain(through_tables.iter().filter(|id| !on_it.contains(id))).cloned().collect();
        let grants = self.store.grants_on(&ids).await?;
        let given = grants.into_iter().filter(|grant| grant.level > AccessLevel::None && self.is_told_of(grant, &accesses));
        let given = given.filter_map(|grant| if on_it.contains(&grant.row_id) { Some(grant) } else { self.as_given_by_table(grant, id, &places) });
        let tells_givers = manages(&subject, &accesses);
        let is_this = |grant: &Grant| grant.row_id == id && (grant.table_id == TABLES_REGISTRY) == (list == TABLES_REGISTRY);
        Ok(WhoHasAccess {
            my_level: mine.level(),
            my_share_up_to: mine.may_give().level(),
            me: self.principals.clone(),
            public_level: subject.access(&Accesses::new(&public, &places)).level(),
            grants: self.with_emails(given.map(|grant| ToldGrant { inherited: !is_this(&grant), email: None, given_by_email: None, grant }).collect(), tells_givers).await?,
        })
    }

    /// The table a node is looked at in, the homes of its classes, and the tables above those: what may show it.
    fn tables_around(&self, table_id: &str, node_id: &str, places: &Places) -> BTreeSet<String> {
        let class_ids = places.nodes.get(node_id).map_or(&[][..], |place| &place.effective_classes);
        let homes = class_ids.iter().map(String::as_str).chain([table_id]);
        homes.flat_map(|home| self.granted.sharing.with_those_above_it(home)).collect()
    }

    /// A grant on a table, with what it gives of the node: no more than the table may pass on. None: nothing.
    fn as_given_by_table(&self, grant: Grant, node_id: &str, places: &Places) -> Option<Grant> {
        let holder = Granted::new(Arc::clone(&self.granted.sharing), slice::from_ref(&grant.principal), &Links::Any, GivenNodes::default());
        let given: Access = holder.node_accesses(&places.nodes).get(node_id).copied().unwrap_or_default();
        let level = grant.level.min(given.level());
        (level > AccessLevel::None).then(|| Grant { level, share_up_to: grant.share_up_to.min(given.share_up_to()), ..grant })
    }

    fn is_told_of(&self, grant: &Grant, accesses: &Accesses) -> bool {
        let manages = manages(&Subject::of_grant(&grant.table_id, &grant.row_id), accesses);
        is_told_of_grant(&grant.principal, grant.given_by(), self.person.as_deref(), &self.principals, manages)
    }

    async fn with_emails(&self, mut grants: Vec<ToldGrant>, tells_givers: bool) -> Result<Vec<ToldGrant>> {
        let giver_of = |told: &ToldGrant| told.grant.given_by().filter(|_| tells_givers).map(str::to_string);
        let holder_of = |told: &ToldGrant| user_id_of(&told.grant.principal).map(str::to_string);
        let people: BTreeSet<String> = grants.iter().flat_map(|told| [holder_of(told), giver_of(told)]).flatten().collect();
        let emails = self.store.user_emails(&people.into_iter().collect::<Vec<_>>()).await?;
        let email_of = |user_id: Option<String>| user_id.and_then(|user_id| emails.get(&user_id).cloned());
        for told in &mut grants {
            told.email = email_of(holder_of(told));
            told.given_by_email = email_of(giver_of(told));
        }
        Ok(grants)
    }
}

/// Where grants give access to a table, a class or a node by being on it or above it. `places`: of the node.
pub fn grants_up_from(table_id: &str, row_id: &str, sharing: &Sharing, places: &Places) -> Vec<String> {
    if table_id == TABLES_REGISTRY {
        return sharing.with_those_above_it(row_id);
    }
    let mut ids: BTreeSet<String> = places.nodes.keys().cloned().chain([row_id.to_string()]).collect();
    if sharing.is_class(row_id) {
        ids.extend(sharing.with_those_above_it(row_id));
    }
    ids.into_iter().collect()
}
