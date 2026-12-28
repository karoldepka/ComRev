//! The order people put things in by hand. Each has a key (a fractional index) that sorts between those of its
//! neighbours, so putting one elsewhere writes only that one.

use anyhow::Result;
use fractional_index::FractionalIndex;
use sqlx::{Postgres, QueryBuilder, Transaction};

use super::{actor_id, ensure_row_written, push_view_filter, row_table_ident, PgStore, ROW_POSITION_COL, TABLES_REGISTRY_ID};

/// Something's id, and its key.
pub(super) type Keyed = (String, String);

/// The key that puts `id` right after `after_id`; if that is not there, right before `before_id`; else first when
/// `after_id` is empty, last otherwise.
pub(super) fn key_between(ordered: &[Keyed], id: &str, after_id: &str, before_id: &str) -> Result<String> {
    let others: Vec<&Keyed> = ordered.iter().filter(|(other, _)| other != id).collect();
    let index_of = |id: &str| (!id.is_empty()).then(|| others.iter().position(|(other, _)| other == id)).flatten();
    let slot = match (index_of(after_id), index_of(before_id)) {
        (Some(after), _) => after + 1,
        (None, Some(before)) => before,
        (None, None) if after_id.is_empty() => 0,
        (None, None) => others.len(),
    };
    let key_at = |index: usize| others.get(index).and_then(|(_, key)| FractionalIndex::from_string(key).ok());
    let (lower, upper) = (slot.checked_sub(1).and_then(key_at), key_at(slot));
    let key = FractionalIndex::new(lower.as_ref(), upper.as_ref())
        .ok_or_else(|| anyhow::anyhow!("cannot order {id} between its neighbours"))?;
    Ok(key.to_string())
}

impl PgStore {
    /// Puts a row elsewhere in the order of a table's rows (of the tables themselves: `tables`). Returns its new key.
    pub(super) async fn order_row(&self, table_id: &str, row_id: &str, after_id: &str, before_id: &str) -> Result<String> {
        let mut transaction = self.pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(format!("row-order:{table_id}"))
            .execute(&mut *transaction)
            .await?;
        let ordered = ordered_rows(&mut transaction, table_id).await?;
        let key = key_between(&ordered, row_id, after_id, before_id)?;
        let placed = sqlx::query(&format!(
            "UPDATE {} SET {ROW_POSITION_COL} = $2, who_last_modified = COALESCE($3, who_last_modified), modify_count = modify_count + 1
             WHERE id = $1 AND when_deleted IS NULL",
            row_table_ident(table_id),
        ))
        .bind(row_id)
        .bind(&key)
        .bind(actor_id())
        .execute(&mut *transaction)
        .await?;
        ensure_row_written(placed, table_id, row_id)?;
        transaction.commit().await?;
        Ok(key)
    }
}

/// Whether each has a key, and a larger one than the one before it: something can be put between any two of them.
pub(super) fn have_room(ordered: &[(String, Option<String>)]) -> bool {
    let keys: Option<Vec<FractionalIndex>> =
        ordered.iter().map(|(_, key)| FractionalIndex::from_string(key.as_deref()?).ok()).collect();
    keys.is_some_and(|keys| keys.windows(2).all(|pair| pair[0] < pair[1]))
}

/// A table's rows in their order. When some have no key (or one of an older kind), or two have the same, all get new
/// ones, in the order they are shown in now.
async fn ordered_rows(transaction: &mut Transaction<'_, Postgres>, table_id: &str) -> Result<Vec<Keyed>> {
    let rows_of = row_table_ident(table_id);
    let mut sql = QueryBuilder::<Postgres>::new(format!("SELECT id, {ROW_POSITION_COL} FROM {rows_of} WHERE when_deleted IS NULL"));
    if table_id != TABLES_REGISTRY_ID {
        push_view_filter(&mut sql, table_id);
    }
    sql.push(format!(" ORDER BY {ROW_POSITION_COL} NULLS LAST, when_created, id COLLATE \"C\""));
    let rows: Vec<(String, Option<String>)> = sql.build_query_as().fetch_all(&mut **transaction).await?;
    if have_room(&rows) {
        return Ok(rows.into_iter().filter_map(|(id, key)| Some((id, key?))).collect());
    }
    let ordered = with_new_keys(rows.into_iter().map(|(id, _)| id));
    let (ids, keys): (Vec<String>, Vec<String>) = ordered.iter().cloned().unzip();
    sqlx::query(&format!(
        "UPDATE {rows_of} AS row SET {ROW_POSITION_COL} = keyed.key FROM unnest($1::text[], $2::text[]) AS keyed(id, key) WHERE row.id = keyed.id"
    ))
    .bind(ids)
    .bind(keys)
    .execute(&mut **transaction)
    .await?;
    Ok(ordered)
}

pub(super) fn with_new_keys(ids: impl Iterator<Item = String>) -> Vec<Keyed> {
    let mut last: Option<FractionalIndex> = None;
    ids.map(|id| {
        let next = FractionalIndex::new(last.as_ref(), None).unwrap_or_default();
        let key = next.to_string();
        last = Some(next);
        (id, key)
    })
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The ids in the order their keys give, after `id` was put somewhere.
    fn order_after(id: &str, after_id: &str, before_id: &str) -> String {
        let mut ordered = with_new_keys(["a", "b", "c"].into_iter().map(str::to_string));
        let key = key_between(&ordered, id, after_id, before_id).unwrap();
        ordered.retain(|(other, _)| other != id);
        ordered.push((id.to_string(), key));
        ordered.sort_by(|(_, first), (_, second)| first.cmp(second));
        ordered.into_iter().map(|(id, _)| id).collect()
    }

    #[test]
    fn a_thing_goes_next_to_its_new_neighbour() {
        assert_eq!(order_after("c", "a", "b"), "acb");
        assert_eq!(order_after("a", "b", ""), "bac");
        assert_eq!(order_after("a", "c", ""), "bca");
        assert_eq!(order_after("c", "", ""), "cab", "after nothing: first");
    }

    #[test]
    fn there_is_no_room_between_equal_keys_nor_without_a_key() {
        let keyed = |keys: [Option<&str>; 2]| keys.map(|key| ("id".to_string(), key.map(str::to_string)));
        assert!(have_room(&keyed([Some("80"), Some("8180")])));
        assert!(!have_room(&keyed([Some("80"), Some("80")])));
        assert!(!have_room(&keyed([Some("8180"), Some("80")])));
        assert!(!have_room(&keyed([Some("80"), None])));
        assert!(!have_room(&keyed([Some("80"), Some("not a key")])));
        let all_new: Vec<_> = with_new_keys((0..300).map(|n| n.to_string())).into_iter().map(|(id, key)| (id, Some(key))).collect();
        assert!(have_room(&all_new));
    }

    #[test]
    fn when_a_neighbour_is_gone_the_other_one_counts() {
        assert_eq!(order_after("c", "gone", "b"), "acb");
        assert_eq!(order_after("a", "gone", "gone too"), "bca", "last");
        assert_eq!(order_after("new", "b", ""), "abnewc");
    }
}
