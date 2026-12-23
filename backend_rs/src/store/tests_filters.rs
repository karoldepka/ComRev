//! The filters of a rows query (`pg_filters.rs`) on real rows, against the databases of `test_databases.rs`.

use std::collections::HashMap;

use serde_json::json;

use super::test_databases::{make_test_store, TestStore};

use crate::custom_column::CustomColumnInput;
use crate::types::RowQuery;

const TABLE: &str = "filtered";

async fn store_with_rows() -> TestStore {
    let store = make_test_store().await;
    store.create_table(TABLE, "Filtered", None, None, None).await.unwrap();
    for (id, kind) in [("done", "boolean"), ("about", "text"), ("tags", "array"), ("person", "reference")] {
        let column = CustomColumnInput {
            types: Some(vec![kind.to_owned()]),
            ref_table_id: (kind == "reference").then(|| TABLE.to_owned()),
            ..Default::default()
        };
        store.upsert_custom_column(TABLE, id, &column).await.unwrap();
    }
    let rows = [
        json!({ "id": "yes", "full_name": "One <b>big</b> thing", "done": true, "done__value_note": "the <b>do</b>cs say so &amp; more",
                "about": "a <i>quiet</i> place", "tags": ["red", "100% wool"], "person": "anna", "stars_diff": { "7d": 12 } }),
        json!({ "id": "no", "full_name": "Two", "done": false, "done__value_note": "asked in March, not yet",
                "about": "plain a_b text", "tags": [], "person": ["anna", "bartek"], "stars_diff": { "7d": 3 } }),
        json!({ "id": "not_set", "full_name": "Three", "about": "", "person": null, "tags": ["blue"] }),
        json!({ "id": "note_only", "full_name": "Four", "done": null, "done__value_note": "ask the docs team", "about": " ",
                "description": "first line\nsecond line" }),
    ];
    store.upsert_rows_batch(TABLE, &rows).await.unwrap();
    store
}

/// The rows a query keeps, by id, in alphabetical order.
async fn kept(store: &TestStore, params: &[(&str, &str)]) -> Vec<String> {
    let map: HashMap<String, String> = params.iter().map(|(key, value)| (key.to_string(), value.to_string())).collect();
    let query = RowQuery { page: 1, per_page: 50, ..RowQuery::from_map(&map) };
    let page = store.list_data_rows(TABLE, &query).await.unwrap_or_else(|error| panic!("{params:?}: {error}"));
    let mut ids: Vec<String> = page.data.iter().map(|row| row["id"].as_str().unwrap().to_owned()).collect();
    ids.sort();
    assert_eq!(page.total as usize, ids.len());
    ids
}

#[tokio::test]
async fn integration_yes_no_filters_tell_not_set_from_no() {
    let store = store_with_rows().await;
    assert_eq!(kept(&store, &[("done", "true")]).await, ["yes"]);
    assert_eq!(kept(&store, &[("done", "false")]).await, ["no"], "a cell nobody answered is not a no");
    assert_eq!(kept(&store, &[("done", "__empty__")]).await, ["not_set", "note_only"]);
    assert_eq!(kept(&store, &[("done", "true,__empty__")]).await, ["not_set", "note_only", "yes"]);
    assert_eq!(kept(&store, &[("done", "true,false")]).await, ["no", "yes"]);
}

#[tokio::test]
async fn integration_notes_on_values_are_filtered_by_their_words() {
    let store = store_with_rows().await;
    let note = "done__value_note_like";
    assert_eq!(kept(&store, &[(note, "docs")]).await, ["note_only", "yes"], "a word half in bold is one word");
    assert_eq!(kept(&store, &[(note, "SO & MORE")]).await, ["yes"], "in any case, characters as they show");
    assert_eq!(kept(&store, &[(note, "<b>")]).await, Vec::<String>::new(), "tags are not words");
    assert_eq!(kept(&store, &[(note, "docs"), ("done", "true")]).await, ["yes"], "with a value: both hold");
    assert_eq!(kept(&store, &[(note, "march, team")]).await, ["no", "note_only"], "either of two");
    assert_eq!(kept(&store, &[("done__value_note", "__empty__")]).await, ["not_set"], "values nobody explained");
    assert_eq!(kept(&store, &[("q", "docs")]).await, ["note_only", "yes"], "the whole-table search finds notes too");
}

#[tokio::test]
async fn integration_texts_are_filtered_by_the_words_people_read() {
    let store = store_with_rows().await;
    assert_eq!(kept(&store, &[("about_like", "a quiet place")]).await, ["yes"]);
    assert_eq!(kept(&store, &[("about_like", "a_b")]).await, ["no"], "an underscore is a character, not any");
    assert_eq!(kept(&store, &[("about", "__empty__")]).await, ["not_set", "note_only"], "blank is empty");
    assert_eq!(kept(&store, &[("full_name_like", "big thing")]).await, ["yes"]);
    assert_eq!(kept(&store, &[("q", "big thing")]).await, ["yes"]);
    assert_eq!(kept(&store, &[("q", "quiet pl")]).await, ["yes"]);
    assert_eq!(kept(&store, &[("q", "docs say so & m")]).await, ["yes"], "with tags within a word, and an entity");
    assert_eq!(kept(&store, &[("q", "a_b text")]).await, ["no"]);
    assert_eq!(kept(&store, &[("q", "first line second")]).await, ["note_only"], "a line break is a space");
    assert_eq!(kept(&store, &[("q", "ask team")]).await, Vec::<String>::new(), "the words stand together, as typed");
    assert_eq!(kept(&store, &[("q", "%")]).await, Vec::<String>::new(), "only texts and notes are searched");
}

#[tokio::test]
async fn integration_lists_references_and_columns_kept_deeper_are_filtered() {
    let store = store_with_rows().await;
    assert_eq!(kept(&store, &[("person", "anna")]).await, ["no", "yes"], "one node or a list of them");
    assert_eq!(kept(&store, &[("person", "bartek,__empty__")]).await, ["no", "not_set", "note_only"]);
    assert_eq!(kept(&store, &[("tags", "__empty__")]).await, ["no", "note_only"]);
    assert_eq!(kept(&store, &[("tags_like", "100%")]).await, ["yes"], "rows without a list are no error");
    assert_eq!(kept(&store, &[("stars_diff__7d_min", "10")]).await, ["yes"], "by the column's id");
    assert_eq!(kept(&store, &[("stars_diff__7d_max", "10")]).await, ["no"]);
    assert_eq!(kept(&store, &[("when_created_after", "2000-01-01T00:00:00Z")]).await.len(), 4, "a column of the node itself");
    assert_eq!(kept(&store, &[("when_created_after", "2999-01-01T00:00:00Z")]).await, Vec::<String>::new());
}

/// The words of a text are the same here as on a device, which filters its own rows (structable/utils/plainWords.ts).
#[tokio::test]
async fn integration_plain_words_match_the_cases_shared_with_the_app() {
    let store = make_test_store().await;
    let pool = store.direct_pool().await;
    let cases: Vec<serde_json::Value> = serde_json::from_str(include_str!("../../../sync_model/cases/plain_words.json")).unwrap();
    assert!(!cases.is_empty());
    for case in &cases {
        let words: String =
            sqlx::query_scalar("SELECT plain_words($1)").bind(case["text"].as_str().unwrap()).fetch_one(&pool).await.unwrap();
        assert_eq!(words, case["words"].as_str().unwrap(), "{}", case["about"]);
    }
    let nothing: Option<String> = sqlx::query_scalar("SELECT plain_words(NULL)").fetch_one(&pool).await.unwrap();
    assert_eq!(nothing, None);
}
