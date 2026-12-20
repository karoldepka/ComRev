//! Sharing: who may see and change which nodes. The rules live in sync_model (`access`, `service::authorize`);
//! this module applies them to REST requests, serves the Share dialog, and makes the configured owner
//! (`OWNER_EMAIL`) owner of every table that has none.

use std::sync::Arc;

use axum::{
    extract::{Query, Request, State},
    http::{Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sync_model::access::{email_principal, AccessLevel, PUBLIC_PRINCIPAL};
use sync_model::service::{actor_principals, current_actor, describe_node, TABLES_REGISTRY};

use crate::{data_row::AppState, error::db_err, store::DataStore};

/// One grant: `principal` has `level` on node (table_id, row_id) and everything under it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, sqlx::FromRow)]
pub struct NodeGrant {
    pub table_id: String,
    pub row_id: String,
    pub principal: String,
    pub level: String,
    pub who_created: Option<String>,
    pub when_created: DateTime<Utc>,
    pub when_last_modified: DateTime<Utc>,
}

/// Everyone the current request acts as.
pub fn request_principals() -> Vec<String> {
    actor_principals(current_actor().as_ref())
}

/// The current request's access to a node (`row_id` None = the whole table).
pub async fn request_level(store: &dyn DataStore, table_id: &str, row_id: Option<&str>) -> anyhow::Result<AccessLevel> {
    Ok(AccessLevel::from_rank(store.access_rank(&request_principals(), table_id, row_id).await?))
}

// ── REST enforcement ──────────────────────────────────────────────────────────

/// What a REST request needs, from its method and path. Listing rows filters by itself; creating a
/// table is open (its creator becomes owner); routes outside /tables carry no node yet.
#[derive(Debug, PartialEq, Eq)]
enum RestNeed {
    Nothing,
    /// The table, or at least one node in it, is visible (its columns and classes are needed to show it).
    SeeTable(String),
    Level { table_id: String, row_id: Option<String>, level: AccessLevel },
}

fn rest_need(method: &Method, path: &str) -> RestNeed {
    let segments: Vec<&str> = path.trim_matches('/').split('/').collect();
    let ["tables", table_id, rest @ ..] = segments.as_slice() else { return RestNeed::Nothing };
    let table_id = table_id.to_string();
    let level = |table_id: String, row_id: Option<&str>, level| RestNeed::Level { table_id, row_id: row_id.map(str::to_string), level };
    match (method, rest) {
        (_, ["data-rows"]) => RestNeed::Nothing,
        (&Method::GET, _) => RestNeed::SeeTable(table_id),
        (&Method::DELETE, []) => level(TABLES_REGISTRY.to_string(), Some(&table_id), AccessLevel::Owner),
        (_, []) => level(TABLES_REGISTRY.to_string(), Some(&table_id), AccessLevel::Edit),
        (_, ["rows", row_id, ..]) if *row_id != "batch-upsert" => level(table_id, Some(row_id), AccessLevel::Edit),
        _ => level(table_id, None, AccessLevel::Edit),
    }
}

/// Refuses (403, with the reason) REST requests the current user may not make.
pub async fn rest_middleware(State(state): State<AppState>, request: Request, next: Next) -> Response {
    let need = rest_need(request.method(), request.uri().path());
    match allowed(&*state.store, &need).await {
        Ok(None) => next.run(request).await,
        Ok(Some(reason)) => {
            tracing::warn!("refused {} {}: {reason}", request.method(), request.uri().path());
            (StatusCode::FORBIDDEN, reason).into_response()
        }
        Err(e) => db_err("access check", e).into_response(),
    }
}

/// None when allowed, else why not.
async fn allowed(store: &dyn DataStore, need: &RestNeed) -> anyhow::Result<Option<String>> {
    Ok(match need {
        RestNeed::Nothing => None,
        RestNeed::SeeTable(table_id) => {
            let readable = store.readable_table_ids(&request_principals()).await?;
            (!readable.contains(table_id)).then(|| format!("not allowed: table {table_id} is not shared with you"))
        }
        RestNeed::Level { table_id, row_id, level } => {
            let has = request_level(store, table_id, row_id.as_deref()).await?;
            (has < *level).then(|| {
                format!("not allowed: needs {level} access to {} (you have {has})", describe_node(table_id, row_id.as_deref()))
            })
        }
    })
}

// ── Share dialog ──────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct NodeQuery {
    pub table_id: String,
    pub row_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SharedGrant {
    #[serde(flatten)]
    pub grant: NodeGrant,
    /// Granted on an ancestor (that node's table and row), not on this node.
    pub inherited: bool,
    /// The person's email, for `user:` grants of known users.
    pub email: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct NodeSharing {
    /// The caller's own access, so the dialog offers only what they may change.
    pub my_level: AccessLevel,
    /// Principals the caller acts as (to mark "you").
    pub me: Vec<String>,
    pub grants: Vec<SharedGrant>,
}

/// GET /sharing?table_id=…&row_id=…: who has access to a node (directly or through an ancestor).
pub async fn node_sharing(
    State(state): State<AppState>,
    Query(query): Query<NodeQuery>,
) -> Result<Json<NodeSharing>, (StatusCode, String)> {
    let store = &*state.store;
    let row_id = query.row_id.as_deref().filter(|row_id| !row_id.is_empty());
    let my_level = request_level(store, &query.table_id, row_id).await.map_err(|e| db_err("sharing", e))?;
    if my_level < AccessLevel::View {
        return Err((StatusCode::FORBIDDEN, format!("not allowed: {} is not shared with you", describe_node(&query.table_id, row_id))));
    }
    let grants = store.grants_up_tree(&query.table_id, row_id).await.map_err(|e| db_err("sharing", e))?;
    let user_ids: Vec<String> =
        grants.iter().filter_map(|grant| grant.principal.strip_prefix("user:").map(str::to_string)).collect();
    let emails = store.user_emails(&user_ids).await.map_err(|e| db_err("sharing", e))?;
    let (this_table, this_row) = match row_id {
        Some(row_id) => (query.table_id.as_str(), row_id),
        None => (TABLES_REGISTRY, query.table_id.as_str()),
    };
    let grants = grants
        .into_iter()
        .map(|grant| SharedGrant {
            inherited: !(grant.table_id == this_table && grant.row_id == this_row),
            email: grant.principal.strip_prefix("user:").and_then(|id| emails.get(id).cloned()),
            grant,
        })
        .collect();
    Ok(Json(NodeSharing { my_level, me: request_principals(), grants }))
}

// ── Owner bootstrap ───────────────────────────────────────────────────────────

/// Makes `owner_email` owner of every table without an owner (tables created before sharing, or by
/// signed-out users), and of the tables registry itself (its columns are set up like any table's), so
/// someone can always manage access. Safe to run on every start.
pub async fn claim_unowned_tables(store: &Arc<dyn DataStore>, owner_email: &str) -> anyhow::Result<usize> {
    let started = std::time::Instant::now();
    let principal = email_principal(owner_email);
    let mut claimed = 0;
    let table_ids = store.list_tables().await?.into_iter().map(|table| table.id);
    for table_id in std::iter::once(TABLES_REGISTRY.to_string()).chain(table_ids) {
        let grants = store.grants_up_tree(TABLES_REGISTRY, Some(&table_id)).await?;
        let owned = grants.iter().any(|grant| grant.row_id == table_id && grant.level == AccessLevel::Owner.as_str());
        if !owned {
            store.set_node_grant(TABLES_REGISTRY, &table_id, &principal, Some(AccessLevel::Owner.as_str())).await?;
            claimed += 1;
        }
    }
    tracing::info!("sharing: the configured owner now owns {claimed} previously unowned table(s) ({}ms)", started.elapsed().as_millis());
    Ok(claimed)
}

/// Without a configured owner, the tables registry is open to edit like a table created signed out
/// (its columns are set up like any table's); a registry that already has grants is left as it is.
pub async fn open_unowned_registry(store: &Arc<dyn DataStore>) -> anyhow::Result<()> {
    let started = std::time::Instant::now();
    let grants = store.grants_up_tree(TABLES_REGISTRY, Some(TABLES_REGISTRY)).await?;
    if grants.iter().any(|grant| grant.row_id == TABLES_REGISTRY) {
        return Ok(());
    }
    store.set_node_grant(TABLES_REGISTRY, TABLES_REGISTRY, PUBLIC_PRINCIPAL, Some(AccessLevel::Edit.as_str())).await?;
    tracing::info!("sharing: the tables registry had no grants; everyone may now edit it ({}ms)", started.elapsed().as_millis());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn need(method: Method, path: &str) -> RestNeed {
        rest_need(&method, path)
    }

    #[test]
    fn rest_routes_need_the_right_access() {
        // (Not `use AccessLevel::*`: its None would shadow Option's.)
        let (edit, owner) = (AccessLevel::Edit, AccessLevel::Owner);
        let level = |table_id: &str, row_id: Option<&str>, level| RestNeed::Level {
            table_id: table_id.into(),
            row_id: row_id.map(str::to_string),
            level,
        };
        assert_eq!(need(Method::GET, "/tables/t1/data-rows"), RestNeed::Nothing);
        assert_eq!(need(Method::GET, "/tables/t1/custom-columns"), RestNeed::SeeTable("t1".into()));
        assert_eq!(need(Method::PATCH, "/tables/t1/rows/r1/values"), level("t1", Some("r1"), edit));
        assert_eq!(need(Method::POST, "/tables/t1/rows/batch-upsert"), level("t1", None, edit));
        assert_eq!(need(Method::POST, "/tables/t1/custom-columns"), level("t1", None, edit));
        assert_eq!(need(Method::PATCH, "/tables/t1"), level("tables", Some("t1"), edit));
        assert_eq!(need(Method::DELETE, "/tables/t1"), level("tables", Some("t1"), owner));
        assert_eq!(need(Method::POST, "/tables"), RestNeed::Nothing);
        assert_eq!(need(Method::GET, "/remarks"), RestNeed::Nothing);
    }
}
