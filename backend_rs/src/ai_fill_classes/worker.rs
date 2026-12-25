//! Goes through the rows one by one, and tells how far it is.

use std::time::Instant;

use anyhow::Result;
use serde::Serialize;
use serde_json::Value;
use sync_model::access::CLASS_OF_CLASSES;
use sync_model::proto::client_op::Payload;
use sync_model::proto::{CreateRowClassOp, PlaceRelationItemOp};
use tokio::sync::mpsc::Sender;

use super::model::{Model, NamedClasses};
use super::web_search::WebSearch;
use super::{prompt, FillRequest};
use crate::app_state::AppState;
use crate::row_class::RowClass;
use crate::store::CLASSES_FIELD;

/// What the page hears (structable/components/AiFillClassesDialog.tsx).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum FillEvent {
    Start {
        total: usize,
    },
    /// After each row. Without its id and name: there was nothing to do for it.
    Progress {
        completed: usize,
        total: usize,
        classes_assigned: usize,
        classes_created: usize,
        error_count: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        row_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        row_name: Option<String>,
        had_error: bool,
    },
    Done {
        rows_processed: usize,
        classes_assigned: usize,
        classes_created: usize,
        errors: Vec<String>,
    },
}

#[derive(Default)]
struct Counts {
    total: usize,
    completed: usize,
    rows_processed: usize,
    classes_assigned: usize,
    classes_created: usize,
    errors: Vec<String>,
}

pub struct Worker {
    state: AppState,
    table_id: String,
    request: FillRequest,
    model: Model,
    web_search: Option<WebSearch>,
    /// Those there are, and those made on the way.
    classes: Vec<RowClass>,
    events: Sender<FillEvent>,
    counts: Counts,
}

impl Worker {
    pub fn new(state: AppState, table_id: String, request: FillRequest, model: Model, classes: Vec<RowClass>, events: Sender<FillEvent>) -> Self {
        let web_search = WebSearch::asked_for(&request);
        Self { state, table_id, request, model, web_search, classes, events, counts: Counts::default() }
    }

    pub async fn fill(mut self, rows: Vec<Value>) {
        let started = Instant::now();
        self.counts.total = rows.len();
        self.tell(FillEvent::Start { total: rows.len() }).await;
        for row in &rows {
            let filled = self.fill_row(row).await;
            self.counts.completed += 1;
            self.tell_progress(row, filled).await;
        }
        let Counts { rows_processed, classes_assigned, classes_created, errors, .. } = std::mem::take(&mut self.counts);
        tracing::info!(table_id = %self.table_id, rows_processed, classes_assigned, classes_created, errors = errors.len(), "classes filled in, in {:?}", started.elapsed());
        self.tell(FillEvent::Done { rows_processed, classes_assigned, classes_created, errors }).await;
    }

    /// False: there is nothing to do for it (it has classes already), or nothing to go by.
    async fn fill_row(&mut self, row: &Value) -> Result<bool> {
        let present = class_ids_of(row);
        if self.request.only_empty && !present.is_empty() {
            return Ok(false);
        }
        let Some(mut known) = prompt::known_of(row, &self.request.fields()) else { return Ok(false) };
        if let Some(web_search) = &self.web_search {
            known.push_str(&web_search.about(name_of(row)).await);
        }
        let answer = self.model.answer(&prompt::task(&self.classes, &self.request), &known).await?;
        let named = NamedClasses::read(&answer)?;
        let (class_ids, failure) = self.find_or_make(named).await;
        self.put_into(row, present, class_ids).await?;
        self.counts.rows_processed += 1;
        failure.map_or(Ok(true), Err)
    }

    /// The ids of the classes named: of those there are, and of new ones. One that can't be made keeps no other back.
    async fn find_or_make(&mut self, named: NamedClasses) -> (Vec<String>, Option<anyhow::Error>) {
        let is_known = |id: &String| self.classes.iter().any(|class| class.id == *id);
        let mut class_ids: Vec<String> = named.assign_existing.into_iter().filter(is_known).collect();
        let mut failure = None;
        let new_names = named.create_new.iter().map(|name| name.trim()).filter(|name| !name.is_empty() && self.request.create_new_classes);
        for name in new_names.map(str::to_string).collect::<Vec<_>>() {
            match self.class_named(&name).await {
                Ok(class_id) => class_ids.push(class_id),
                Err(error) => failure = Some(error.context(format!("the class {name} could not be made"))),
            }
        }
        class_ids.sort();
        class_ids.dedup();
        (class_ids, failure)
    }

    async fn class_named(&mut self, name: &str) -> Result<String> {
        if let Some(known) = self.classes.iter().find(|class| class.name.to_lowercase() == name.to_lowercase()) {
            return Ok(known.id.clone());
        }
        let operation = CreateRowClassOp { id: nanoid::nanoid!(10), table_id: CLASS_OF_CLASSES.to_string(), name: name.to_string(), color: String::new() };
        let made: RowClass = self.state.apply_and_read(Payload::CreateRowClass(operation)).await?;
        self.counts.classes_created += 1;
        self.classes.push(made.clone());
        Ok(made.id)
    }

    /// After the classes it has.
    async fn put_into(&mut self, row: &Value, present: Vec<String>, class_ids: Vec<String>) -> Result<()> {
        let new_ids: Vec<String> = class_ids.into_iter().filter(|class_id| !present.contains(class_id)).collect();
        let mut last = present.last().cloned().unwrap_or_default();
        for class_id in new_ids {
            let operation = PlaceRelationItemOp {
                table_id: self.table_id.clone(),
                row_id: text_of(row, "id").to_string(),
                field_id: CLASSES_FIELD.to_string(),
                item_id: class_id.clone(),
                after_id: last,
                before_id: String::new(),
            };
            self.state.apply(Payload::PlaceRelationItem(operation)).await?;
            self.counts.classes_assigned += 1;
            last = class_id;
        }
        Ok(())
    }

    async fn tell_progress(&mut self, row: &Value, filled: Result<bool>) {
        let (had_something_to_do, had_error) = (!matches!(filled, Ok(false)), filled.is_err());
        if let Err(error) = filled {
            tracing::warn!(table_id = %self.table_id, row_id = text_of(row, "id"), "filling in classes: {error:#}");
            self.counts.errors.push(format!("{}: {error:#}", name_of(row)));
        }
        let told = |text: &str| had_something_to_do.then(|| text.to_string());
        self.tell(FillEvent::Progress {
            completed: self.counts.completed,
            total: self.counts.total,
            classes_assigned: self.counts.classes_assigned,
            classes_created: self.counts.classes_created,
            error_count: self.counts.errors.len(),
            row_id: told(text_of(row, "id")),
            row_name: told(name_of(row)),
            had_error,
        })
        .await;
    }

    /// (When nobody listens any more, all of this is ended from outside.)
    async fn tell(&self, event: FillEvent) {
        let _ = self.events.send(event).await;
    }
}

fn text_of<'a>(row: &'a Value, field: &str) -> &'a str {
    row[field].as_str().unwrap_or_default()
}

fn name_of(row: &Value) -> &str {
    let name = text_of(row, "full_name");
    if name.is_empty() { text_of(row, "id") } else { name }
}

fn class_ids_of(row: &Value) -> Vec<String> {
    row[CLASSES_FIELD].as_array().into_iter().flatten().filter_map(|id| id.as_str().map(str::to_string)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_page_is_told_as_it_expects() {
        let skipped = FillEvent::Progress {
            completed: 1,
            total: 2,
            classes_assigned: 0,
            classes_created: 0,
            error_count: 0,
            row_id: None,
            row_name: None,
            had_error: false,
        };
        assert_eq!(
            serde_json::to_value(skipped).unwrap(),
            json!({ "type": "progress", "completed": 1, "total": 2, "classes_assigned": 0, "classes_created": 0, "error_count": 0, "had_error": false })
        );
        assert_eq!(serde_json::to_value(FillEvent::Start { total: 3 }).unwrap(), json!({ "type": "start", "total": 3 }));
    }

    #[test]
    fn a_row_without_a_name_is_called_by_its_id() {
        assert_eq!(name_of(&json!({ "id": "n1", "full_name": "" })), "n1");
        assert_eq!(class_ids_of(&json!({ "classes": ["a", "b"] })), ["a", "b"]);
        assert!(class_ids_of(&json!({})).is_empty());
    }
}
