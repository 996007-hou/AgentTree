use super::*;
pub(super) fn read(db: &Connection) -> Result<Vec<Entry>> {
    check(
        db,
        "sessions",
        &["cwd", "updated_at", "is_playground", "deleted_at"],
    )?;
    let mut stmt=db.prepare("SELECT cwd,updated_at,is_playground FROM sessions WHERE deleted_at IS NULL AND cwd IS NOT NULL")?;
    let mut rows = stmt.query([])?;
    let mut out = vec![];
    while let Some(r) = rows.next()? {
        let Ok(raw) = r.get::<_, String>(0) else {
            continue;
        };
        let Some(path) = local_path(&raw) else {
            continue;
        };
        out.push(Entry {
            tool: "WorkBuddy".into(),
            path,
            time: r.get(1).ok(),
            playground: r.get(2).unwrap_or(false),
        });
    }
    Ok(out)
}
pub(super) fn enrich(catalog: &mut Catalog, db: &Connection) {
    let tool = "WorkBuddy";

    let sql = "SELECT cwd, coalesce(nullif(trim(custom_title),''),title,''), updated_at, is_playground FROM sessions WHERE deleted_at IS NULL AND cwd IS NOT NULL";
    if let Ok(mut q) = db.prepare(sql)
        && let Ok(rows) = q.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, bool>(3).unwrap_or(false),
            ))
        })
    {
        for (path, label, time, temp) in rows.flatten() {
            if let Some(path) = local_path(&path) {
                catalog.add(tool, &path, label, time, temp);
            }
        }
    }
}
