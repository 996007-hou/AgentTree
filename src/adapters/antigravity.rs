use super::*;
use crate::uri_path;
use chrono::DateTime;
pub(super) fn read(db: &Connection) -> Result<Vec<Entry>> {
    check(
        db,
        "conversation_summaries",
        &["workspace_uris", "last_modified_time"],
    )?;
    let mut stmt=db.prepare("SELECT workspace_uris,last_modified_time FROM conversation_summaries WHERE workspace_uris IS NOT NULL")?;
    let (mut bad, mut valid) = (false, false);
    let mut rows = stmt.query([])?;
    let mut out = vec![];
    while let Some(r) = rows.next()? {
        let Ok(raw) = r.get::<_, String>(0) else {
            continue;
        };
        let time = r
            .get::<_, String>(1)
            .ok()
            .and_then(|s| DateTime::parse_from_rfc3339(&s).ok())
            .map(|t| t.timestamp_millis());
        let Ok(uris) = serde_json::from_str::<Vec<String>>(&raw) else {
            bad = true;
            continue;
        };
        valid = true;
        for path in uris.iter().filter_map(|s| uri_path(s)) {
            out.push(Entry {
                tool: "Antigravity".into(),
                path,
                time,
                playground: false,
            });
        }
    }
    if bad && !valid {
        return Err(Unsupported.into());
    }
    Ok(out)
}
pub(super) fn enrich(catalog: &mut Catalog, db: &Connection) {
    let tool = "Antigravity";

    let sql = "SELECT workspace_uris, coalesce(title,''), last_modified_time, coalesce(project_id,'') FROM conversation_summaries WHERE workspace_uris IS NOT NULL";
    if let Ok(mut q) = db.prepare(sql)
        && let Ok(rows) = q.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
    {
        for (uris, label, time, project) in rows.flatten() {
            let time =
                chrono::DateTime::parse_from_rfc3339(&time).map_or(0, |v| v.timestamp_millis());
            if let Ok(uris) = serde_json::from_str::<Vec<String>>(&uris) {
                for path in uris.iter().filter_map(|u| uri_path(u)) {
                    catalog.add(tool, &path, label.clone(), time, project.is_empty());
                }
            }
        }
    }
}
