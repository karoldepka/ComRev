//! How a request fails: with a status its sender can act on, and the reason in words.

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use sync_model::service::Refused;

use crate::store::RowDeleted;

/// SQLSTATE: there is one with this key already.
const UNIQUE_VIOLATION: &str = "23505";

pub type ApiResult<Answer> = Result<Answer, ApiError>;

#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub reason: String,
    /// What led to it, for the server's log.
    details: String,
}

impl ApiError {
    pub fn new(status: StatusCode, reason: impl Into<String>) -> Self {
        Self { status, reason: reason.into(), details: String::new() }
    }

    pub fn not_found(what: &str) -> Self {
        Self::new(StatusCode::NOT_FOUND, format!("there is no {what}"))
    }
}

impl From<(StatusCode, String)> for ApiError {
    fn from((status, reason): (StatusCode, String)) -> Self {
        Self::new(status, reason)
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(error: anyhow::Error) -> Self {
        Self { status: status_of(&error), reason: error.to_string(), details: format!("{error:#}") }
    }
}

fn status_of(error: &anyhow::Error) -> StatusCode {
    if error.downcast_ref::<Refused>().is_some() {
        return StatusCode::FORBIDDEN;
    }
    if error.downcast_ref::<RowDeleted>().is_some() {
        return StatusCode::GONE;
    }
    match error.downcast_ref::<sqlx::Error>() {
        Some(sqlx::Error::Database(database)) if database.code().as_deref() == Some(UNIQUE_VIOLATION) => StatusCode::BAD_REQUEST,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let Self { status, reason, details } = self;
        let told = if details.is_empty() { &reason } else { &details };
        if status.is_server_error() {
            tracing::error!("{status}: {told}");
        } else {
            tracing::warn!("{status}: {told}");
        }
        (status, reason).into_response()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sync_model::service::refused;

    #[test]
    fn the_status_tells_whether_it_may_work_later() {
        let status = |error: anyhow::Error| ApiError::from(error).status;
        assert_eq!(status(refused("this needs edit access")), StatusCode::FORBIDDEN);
        assert_eq!(status(RowDeleted { table_id: "t".into(), row_id: "r".into() }.into()), StatusCode::GONE);
        assert_eq!(status(sqlx::Error::PoolTimedOut.into()), StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(status(anyhow::anyhow!("something went wrong")), StatusCode::INTERNAL_SERVER_ERROR);
    }

    #[test]
    fn its_sender_hears_the_reason_and_the_log_what_led_to_it() {
        let error = ApiError::from(anyhow::anyhow!("host db.example answered nothing").context("the rows could not be read"));
        assert_eq!(error.reason, "the rows could not be read");
        assert_eq!(error.details, "the rows could not be read: host db.example answered nothing");
    }
}
