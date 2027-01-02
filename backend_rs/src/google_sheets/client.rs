//! The few requests to Google Sheets this needs (https://developers.google.com/workspace/sheets/api/reference/rest).

use std::time::Duration;

use chrono_tz::Tz;
use reqwest::{RequestBuilder, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};

use super::account::Account;
use super::cell::SheetCell;
use super::notes::NotesByCell;
use super::problem::Problem;

const API: &str = "https://sheets.googleapis.com";
/// Another address for it: the tests' own stand-in for Google.
const API_ADDRESS: &str = "GOOGLE_SHEETS_API";
/// (Google itself gives up after three minutes.)
const ANSWER_WITHIN: Duration = Duration::from_secs(180);
const CONNECT_WITHIN: Duration = Duration::from_secs(15);
/// What is asked about a spreadsheet: not its cells.
const FIELDS: &str = "properties.timeZone,sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)),developerMetadata(metadataKey,metadataValue))";

pub struct SheetsClient {
    pub account: Account,
    http: reqwest::Client,
    api: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Spreadsheet {
    #[serde(default)]
    properties: SpreadsheetProperties,
    #[serde(default)]
    pub sheets: Vec<SheetTab>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpreadsheetProperties {
    #[serde(default)]
    time_zone: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetTab {
    pub properties: TabProperties,
    #[serde(default)]
    developer_metadata: Vec<Metadata>,
}

/// (What is 0 is left out of Google's answers.)
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabProperties {
    #[serde(default)]
    pub sheet_id: i64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub grid_properties: GridProperties,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GridProperties {
    #[serde(default)]
    pub row_count: usize,
    #[serde(default)]
    pub column_count: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Metadata {
    metadata_key: Option<String>,
    metadata_value: Option<String>,
}

impl Spreadsheet {
    /// Dates in it are by the clock there.
    pub fn zone(&self) -> Tz {
        self.properties.time_zone.parse().unwrap_or_else(|_| {
            tracing::warn!("the time zone '{}' of a Google Sheet is not known: its dates are in UTC", self.properties.time_zone);
            Tz::UTC
        })
    }
}

impl SheetTab {
    /// What was noted about it under this key.
    pub fn note(&self, key: &str) -> Option<&str> {
        self.developer_metadata.iter().find(|noted| noted.metadata_key.as_deref() == Some(key))?.metadata_value.as_deref()
    }
}

impl SheetsClient {
    pub fn new(account: Account) -> anyhow::Result<Self> {
        let api = std::env::var(API_ADDRESS).unwrap_or_else(|_| API.to_string());
        Self::at(api, account)
    }

    pub fn at(api: String, account: Account) -> anyhow::Result<Self> {
        let http = reqwest::Client::builder().connect_timeout(CONNECT_WITHIN).timeout(ANSWER_WITHIN).build()?;
        Ok(Self { account, http, api })
    }

    pub async fn spreadsheet(&self, id: &str) -> Result<Spreadsheet, Problem> {
        let address = format!("{}/v4/spreadsheets/{id}", self.api);
        self.ask(|| self.http.get(&address).query(&[("fields", FIELDS)])).await
    }

    /// What the cells of a tab hold.
    pub async fn cells(&self, id: &str, tab_id: i64) -> Result<Vec<Vec<SheetCell>>, Problem> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Answer {
            #[serde(default)]
            value_ranges: Vec<Matched>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Matched {
            value_range: Range,
        }
        #[derive(Deserialize)]
        struct Range {
            #[serde(default)]
            values: Vec<Vec<Value>>,
        }
        let address = format!("{}/v4/spreadsheets/{id}/values:batchGetByDataFilter", self.api);
        let asked = json!({
            "dataFilters": [{ "gridRange": { "sheetId": tab_id } }],
            "majorDimension": "ROWS", "valueRenderOption": "UNFORMATTED_VALUE", "dateTimeRenderOption": "SERIAL_NUMBER",
        });
        let answer: Answer = self.ask(|| self.http.post(&address).json(&asked)).await?;
        let rows = answer.value_ranges.into_iter().flat_map(|matched| matched.value_range.values);
        Ok(rows.map(|row| row.iter().map(SheetCell::read).collect()).collect())
    }

    /// What is noted on the cells of a tab.
    pub async fn notes(&self, id: &str, tab_id: i64) -> Result<NotesByCell, Problem> {
        #[derive(Deserialize)]
        struct Answer {
            #[serde(default)]
            sheets: Vec<Sheet>,
        }
        #[derive(Deserialize)]
        struct Sheet {
            #[serde(default)]
            data: Vec<Part>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", default)]
        #[derive(Default)]
        struct Part {
            start_row: usize,
            start_column: usize,
            row_data: Vec<Row>,
        }
        #[derive(Deserialize, Default)]
        #[serde(default)]
        struct Row {
            values: Vec<Noted>,
        }
        #[derive(Deserialize, Default)]
        #[serde(default)]
        struct Noted {
            note: String,
        }
        let address = format!("{}/v4/spreadsheets/{id}:getByDataFilter", self.api);
        let asked = json!({ "dataFilters": [{ "gridRange": { "sheetId": tab_id } }] });
        let fields = "sheets(data(startRow,startColumn,rowData(values(note))))";
        let answer: Answer = self.ask(|| self.http.post(&address).query(&[("fields", fields)]).json(&asked)).await?;
        let mut notes = NotesByCell::new();
        for part in answer.sheets.into_iter().flat_map(|sheet| sheet.data) {
            for (row, cells) in part.row_data.into_iter().enumerate() {
                let noted = cells.values.into_iter().enumerate().filter(|(_, cell)| !cell.note.is_empty());
                notes.extend(noted.map(|(column, cell)| ((part.start_row + row, part.start_column + column), cell.note)));
            }
        }
        Ok(notes)
    }

    /// All of `requests`, or (when one is refused) none.
    pub async fn change(&self, id: &str, requests: &[Value]) -> Result<(), Problem> {
        let address = format!("{}/v4/spreadsheets/{id}:batchUpdate", self.api);
        let _: Value = self.ask(|| self.http.post(&address).json(&json!({ "requests": requests }))).await?;
        Ok(())
    }

    async fn ask<Answer: serde::de::DeserializeOwned>(&self, request: impl Fn() -> RequestBuilder) -> Result<Answer, Problem> {
        let mut answer = self.send(request()).await?;
        if answer.status() == StatusCode::UNAUTHORIZED {
            self.account.forget_token().await;
            answer = self.send(request()).await?;
        }
        let status = answer.status();
        if status.is_success() {
            return answer.json().await.map_err(|error| Problem::passing(format!("Google's answer could not be read ({})", error.without_url())));
        }
        let reason = answer.text().await.unwrap_or_default();
        tracing::warn!("Google Sheets answered {status}: {reason}");
        Err(problem_of(status, &reason, &self.account.email))
    }

    async fn send(&self, request: RequestBuilder) -> Result<reqwest::Response, Problem> {
        let token = self.account.token(&self.http).await?;
        // (Without the address: the sheet's id is in it, and this is logged and told.)
        request.bearer_auth(token).send().await.map_err(|error| Problem::passing(format!("Google Sheets could not be reached ({})", error.without_url())))
    }
}

/// What a refusal means for whoever linked the sheet.
fn problem_of(status: StatusCode, answer: &str, email: &str) -> Problem {
    let answer: Value = serde_json::from_str(answer).unwrap_or_default();
    let message = answer["error"]["message"].as_str().unwrap_or("no reason given");
    let is_switched_off = answer["error"]["details"].as_array().into_iter().flatten().any(|detail| detail["reason"] == "SERVICE_DISABLED");
    match status {
        StatusCode::TOO_MANY_REQUESTS => Problem::passing("Google Sheets takes no more changes for now"),
        _ if status.is_server_error() => Problem::passing(format!("Google Sheets has a problem of its own ({status})")),
        StatusCode::FORBIDDEN if is_switched_off => Problem::lasting(format!("the Google Sheets API is not enabled for the server's account: {message}")),
        StatusCode::FORBIDDEN => Problem::lasting(format!("the sheet is not shared with {email}: in the sheet, press Share and add this email as an Editor")),
        StatusCode::NOT_FOUND => Problem::lasting("there is no such sheet: its address is wrong, or it was deleted"),
        _ => Problem::lasting(format!("Google Sheets refused the change: {message}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refusal_says_what_to_do_about_it() {
        let problem = |status: u16, answer: Value| problem_of(StatusCode::from_u16(status).unwrap(), &answer.to_string(), "sheets@example.com");
        let refused = problem(403, json!({ "error": { "code": 403, "message": "The caller does not have permission", "status": "PERMISSION_DENIED" } }));
        assert!(!refused.may_pass && refused.words.contains("not shared with sheets@example.com"), "{refused:?}");
        let switched_off = problem(403, json!({ "error": { "message": "Enable it by visiting …", "details": [{ "reason": "SERVICE_DISABLED" }] } }));
        assert!(switched_off.words.contains("not enabled") && switched_off.words.contains("Enable it by visiting"));
        assert!(problem(404, json!({})).words.contains("no such sheet"));
        assert!(problem(429, json!({})).may_pass && problem(503, json!("down")).may_pass);
        assert!(problem(400, json!({ "error": { "message": "This action would increase the number of cells" } })).words.contains("number of cells"));
    }

    #[test]
    fn a_spreadsheet_is_read_as_google_answers_it() {
        let answer = json!({
            "properties": { "timeZone": "Europe/Warsaw" },
            "sheets": [
                { "properties": { "title": "Sheet1", "gridProperties": { "rowCount": 1000, "columnCount": 26 } } },
                { "properties": { "sheetId": 5, "title": "Tasks" }, "developerMetadata": [{ "metadataKey": "k", "metadataValue": "v" }] },
            ],
        });
        let read: Spreadsheet = serde_json::from_value(answer).unwrap();
        assert_eq!((read.zone(), read.sheets[0].properties.sheet_id, read.sheets[0].note("k")), (Tz::Europe__Warsaw, 0, None));
        assert_eq!((read.sheets[1].note("k"), read.sheets[1].properties.grid_properties.row_count), (Some("v"), 0));
    }
}
