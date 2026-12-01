use super::{error, plain_path, read_json_limited, respond};
use anyhow::Result;
use axum::{
    extract::Request,
    http::{Method, StatusCode},
    response::Response,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    fs,
    io::{ErrorKind, Write},
    path::Path,
};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Focus {
    Common,
    Structure,
    Grammar,
    Overall,
}

#[derive(Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    id: String,
    focus: Focus,
    created_at: String,
    transcript_count: Option<u32>,
}

#[derive(Deserialize, Serialize)]
struct Report {
    #[serde(flatten)]
    summary: Summary,
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Draft {
    focus: Focus,
    transcript_count: Option<u32>,
    text: String,
}

pub(super) async fn route(folder: &Path, req: Request, path: &str) -> Result<Response> {
    let folder = folder.to_owned();
    if path == "/api/feedback/reports" && req.method() == Method::GET {
        return tokio::task::spawn_blocking(move || {
            Ok(respond(StatusCode::OK, json!({"reports": list(&folder)?})))
        })
        .await?;
    }
    let id = path
        .strip_prefix("/api/feedback/reports/")
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(|| error(404, "Review not found."))?
        .to_string();
    match *req.method() {
        Method::GET => {
            tokio::task::spawn_blocking(move || {
                let report = read(&folder.join(format!("{id}.json")))?;
                Ok(respond(StatusCode::OK, json!(report)))
            })
            .await?
        }
        Method::PUT => {
            let body = read_json_limited(req, 384 * 1024).await?;
            let mut draft: Draft = serde_json::from_value(body)
                .map_err(|_| error(400, "Choose a review focus and enter the feedback to save."))?;
            draft.text = draft.text.trim().to_owned();
            if draft.text.is_empty()
                || draft.text.encode_utf16().count() > 50_000
                || draft.transcript_count == Some(0)
            {
                return Err(error(400, "Enter feedback of up to 50,000 characters."));
            }
            tokio::task::spawn_blocking(move || {
                let report = save(&folder, id, draft)?;
                Ok(respond(StatusCode::OK, json!(report)))
            })
            .await?
        }
        _ => Err(error(404, "Review not found.")),
    }
}

fn read(path: &Path) -> Result<Report> {
    if !path.parent().is_some_and(|parent| plain_path(parent, true)) || !plain_path(path, false) {
        return Err(error(404, "Review not found."));
    }
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}

fn list(folder: &Path) -> Result<Vec<Summary>> {
    if folder.exists() && !plain_path(folder, true) {
        return Err(error(409, "The review storage folder is unavailable."));
    }
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err.into()),
    };
    let mut reports = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        if let Some(id) = name.to_str().and_then(|name| name.strip_suffix(".json"))
            && Uuid::parse_str(id).is_ok()
            && let Ok(report) = read(&entry.path())
            && report.summary.id == id
        {
            reports.push(report.summary);
        }
    }
    reports.sort_by_cached_key(|report| {
        std::cmp::Reverse(OffsetDateTime::parse(&report.created_at, &Rfc3339).ok())
    });
    Ok(reports)
}

fn save(folder: &Path, id: String, draft: Draft) -> Result<Report> {
    fs::create_dir_all(folder)?;
    if !plain_path(folder, true) {
        return Err(error(409, "The review storage folder is unavailable."));
    }
    let path = folder.join(format!("{id}.json"));
    let report = Report {
        summary: Summary {
            id,
            focus: draft.focus,
            created_at: OffsetDateTime::now_utc().format(&Rfc3339)?,
            transcript_count: draft.transcript_count,
        },
        text: draft.text,
    };
    let mut file = tempfile::NamedTempFile::new_in(folder)?;
    file.write_all(&serde_json::to_vec(&report)?)?;
    file.as_file().sync_all()?;
    if let Err(err) = file.persist_noclobber(&path) {
        if err.error.kind() != ErrorKind::AlreadyExists {
            return Err(err.into());
        }
        let previous = read(&path)?;
        if previous.text != report.text
            || previous.summary.focus != report.summary.focus
            || previous.summary.transcript_count != report.summary.transcript_count
        {
            return Err(error(409, "A different review is already saved here."));
        }
        return Ok(previous);
    }
    #[cfg(unix)]
    fs::File::open(folder)?.sync_all()?;
    Ok(report)
}
