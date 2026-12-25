//! Sorting the rows of a table into classes with a language model: it is told some fields of each row, and names the
//! classes that fit (new ones too, where that is allowed). The model runs in an Ollama this server can reach.

mod model;
mod prompt;
mod web_search;
mod worker;

use axum::extract::{Path, State};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::IntoResponse;
use axum::Json;
use futures::StreamExt;
use serde::Deserialize;
use serde_json::Value;
use sync_model::access::CLASS_OF_CLASSES;
use sync_model::service::{current_actor, with_actor};
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;

use crate::app_state::AppState;
use crate::error::ApiResult;
use crate::reading::Reading;
use crate::store::CLASSES_FIELD;
use crate::types::RowQuery;
use model::Model;
use worker::Worker;

const ROWS_PER_PAGE: u32 = 200;
/// What the model is told of a row when nobody chose it.
const USUAL_FIELDS: [&str; 7] = ["full_name", "description", "url", "topics", "readme", "language", "owner_login"];

#[derive(Debug, Clone, Deserialize)]
pub struct FillRequest {
    /// The model's name in Ollama ("llama3.2").
    ollama_model: String,
    /// The fields the model is told (none: `USUAL_FIELDS`).
    #[serde(default)]
    source_field_ids: Vec<String>,
    /// Leaves rows alone that have classes.
    #[serde(default = "yes")]
    only_empty: bool,
    /// Whether the model may think of new classes.
    #[serde(default = "yes")]
    create_new_classes: bool,
    /// What else the model should know.
    instructions: Option<String>,
    /// Another Ollama than the server's own: one that is open to everyone.
    ollama_base_url: Option<String>,
    /// The order the table is looked at in (`RowQuery::sort`).
    sort: Option<String>,
    /// Looks each row's name up on the web first.
    #[serde(default)]
    enable_web_search: bool,
    /// For Brave Search (none: the server's own, else a search that needs no key).
    brave_api_key: Option<String>,
    web_search_result_count: Option<usize>,
}

fn yes() -> bool {
    true
}

impl FillRequest {
    fn fields(&self) -> Vec<String> {
        if self.source_field_ids.is_empty() {
            return USUAL_FIELDS.map(str::to_string).into();
        }
        self.source_field_ids.clone()
    }
}

/// `POST /tables/:table_id/ai-fill-classes-stream`: goes through the rows its sender may edit, and tells how far it is
/// (server-sent events, see `worker::FillEvent`). It stops when nobody listens any more.
pub async fn fill(State(state): State<AppState>, Path(table_id): Path<String>, Json(request): Json<FillRequest>) -> ApiResult<impl IntoResponse> {
    let model = Model::asked_for(&request).await?;
    let reading = state.reading_of(&[&table_id]).await?;
    let rows = rows_to_fill(&reading, &table_id, &request).await?;
    let classes = reading.row_classes(CLASS_OF_CLASSES).await?;
    let (events, told) = mpsc::channel(64);
    let listener = events.clone();
    let worker = Worker::new(state, table_id, request, model, classes, events);
    tokio::spawn(with_actor(current_actor(), async move {
        tokio::select! {
            () = listener.closed() => tracing::info!("filling in classes: nobody listens any more, so it stops"),
            () = worker.fill(rows) => {}
        }
    }));
    let told = ReceiverStream::new(told).map(|event| Event::default().json_data(event));
    Ok(Sse::new(told).keep_alive(KeepAlive::default()))
}

/// Every row they may edit, with what the model is told of it.
async fn rows_to_fill(reading: &Reading, table_id: &str, request: &FillRequest) -> anyhow::Result<Vec<Value>> {
    let mut select = request.fields();
    select.extend(["full_name", CLASSES_FIELD].map(str::to_string));
    let mut rows = Vec::new();
    for page in 1.. {
        let query = RowQuery { page, per_page: ROWS_PER_PAGE, sort: request.sort.clone(), select: Some(select.clone()), ..Default::default() };
        let read = reading.rows(table_id, query).await?;
        let is_last = read.data.len() < ROWS_PER_PAGE as usize;
        rows.extend(read.into_editable_rows());
        if is_last {
            break;
        }
    }
    Ok(rows)
}
