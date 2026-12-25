//! The server of Structable: a REST interface (routes) and the sync service (gRPC, for the app) over one store.

mod ai_fill_classes;
mod app_state;
mod auth;
mod custom_column;
mod db_config;
mod error;
mod file;
mod flag;
mod hidden;
mod new_rows;
mod ops_log;
mod reading;
mod remark;
mod routes;
mod row_class;
mod store;
mod sync_backend;
mod table;
mod types;
mod url_preview;
mod voicebox;
mod web_tools;
mod write_errors;

use std::future::Future;
use std::net::SocketAddr;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Context;
use app_state::AppState;
use store::{DataStore, MultiStore};
use sync_model::service::Announcer;
use tonic_web::GrpcWebLayer;
use tower_http::cors::CorsLayer;

const LOG_FILTER: &str = "info,backend_rs=debug";
const REST_ADDRESS: &str = "0.0.0.0:3001";
const GRPC_ADDRESS: &str = "0.0.0.0:3002";

/// Things to do instead of serving, by the option that asks for them.
const DELETE_USER_DATA: &str = "--NUKE-USER-DATA";
const DELETE_EVERYTHING: &str = "--NUKE__ALL_DB";
const ENSURE_SCHEMA: &str = "--ensure-schema";

#[tokio::main]
async fn main() -> anyhow::Result<ExitCode> {
    // rustls 0.22+ needs to be told which cryptography to use.
    let _ = rustls::crypto::ring::default_provider().install_default();
    dotenvy::dotenv().ok();
    structable_logger::init(LOG_FILTER);

    let databases = databases()?;
    let options = [DELETE_USER_DATA, DELETE_EVERYTHING, ENSURE_SCHEMA];
    if let Some(option) = options.into_iter().find(|option| std::env::args().any(|argument| argument == *option)) {
        return Ok(do_once(option, &databases).await);
    }
    serve(&databases).await?;
    Ok(ExitCode::SUCCESS)
}

/// The databases (id, address) from databases.toml, else from DB_URLS or DATABASE_URL.
fn databases() -> anyhow::Result<Vec<(String, String)>> {
    if let Some(databases) = db_config::load()? {
        return Ok(databases);
    }
    let addresses = std::env::var("DB_URLS").or_else(|_| std::env::var("DATABASE_URL")).context("databases.toml, DB_URLS or DATABASE_URL must be set")?;
    let addresses = addresses.split(',').map(str::trim).filter(|address| !address.is_empty());
    Ok(addresses.enumerate().map(|(index, address)| (format!("db_{index}"), address.to_string())).collect())
}

async fn open(databases: &[(String, String)], announcer: Announcer) -> anyhow::Result<Arc<MultiStore>> {
    let entries: Vec<(&str, &str)> = databases.iter().map(|(id, address)| (id.as_str(), address.as_str())).collect();
    store::open_all(&entries, announcer).await
}

async fn do_once(option: &str, databases: &[(String, String)]) -> ExitCode {
    let started = Instant::now();
    eprintln!("{option}: working on it…");
    let done = async {
        let store = open(databases, Announcer::default()).await?;
        match option {
            DELETE_USER_DATA => store.nuke_user_data().await,
            DELETE_EVERYTHING => store.nuke_db().await,
            _ => store.ensure_schema().await,
        }
    };
    match done.await {
        Ok(()) => {
            eprintln!("{option}: done in {:?}", started.elapsed());
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("{option}: failed: {error:#}");
            ExitCode::FAILURE
        }
    }
}

async fn serve(databases: &[(String, String)]) -> anyhow::Result<()> {
    let started = Instant::now();
    let announcer = Announcer::default();
    let store = ready_store(databases, announcer.clone()).await;
    // Tokens are checked with the public keys of the sign-in service.
    let auth = auth::Auth::from_env(Arc::clone(&store));
    auth.spawn_refresh();
    let state = AppState::new(store, announcer);

    let rest_address = std::env::var("LISTEN_ADDR").unwrap_or_else(|_| REST_ADDRESS.to_string());
    let rest = tokio::net::TcpListener::bind(&rest_address).await?;
    let grpc_address: SocketAddr = std::env::var("GRPC_ADDR").unwrap_or_else(|_| GRPC_ADDRESS.to_string()).parse()?;
    let grpc = tonic::transport::Server::builder()
        .accept_http1(true)
        .layer(CorsLayer::permissive())
        .layer(GrpcWebLayer::new())
        .layer(tonic::service::interceptor(auth::grpc_interceptor(auth.clone())))
        .add_service(state.sync_service().into_server())
        .serve(grpc_address);
    tracing::info!("ready in {:?}: REST on {rest_address}, gRPC on {grpc_address}", started.elapsed());
    tokio::try_join!(
        async { axum::serve(rest, routes::router(state, auth)).await.map_err(anyhow::Error::from) },
        async { grpc.await.map_err(anyhow::Error::from) },
    )?;
    Ok(())
}

/// With its schema up to date, and with what was cut short when the server stopped last done: nothing is read before.
async fn ready_store(databases: &[(String, String)], announcer: Announcer) -> Arc<dyn DataStore> {
    let store = retry_forever("connect to the databases", || open(databases, announcer.clone())).await;
    retry_forever("bring the schema up to date", || store.ensure_schema()).await;
    store.recover_pending().await;
    store
}

/// Databases that sleep take a while to wake up, and may be out of reach for a moment: the server comes up by itself
/// once one of them answers. (Waits 1 s, 2 s… at most 30 s between tries.)
async fn retry_forever<Done, Trying: Future<Output = anyhow::Result<Done>>>(what: &str, mut attempt: impl FnMut() -> Trying) -> Done {
    let mut pause = Duration::from_secs(1);
    loop {
        match attempt().await {
            Ok(done) => return done,
            Err(error) => {
                tracing::error!("could not {what}, trying again in {}s: {error:#}", pause.as_secs());
                tokio::time::sleep(pause).await;
                pause = (pause * 2).min(Duration::from_secs(30));
            }
        }
    }
}
