use crate::{Result, import, open_source, query};
use rusqlite::Connection;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

type Source = (&'static str, PathBuf);

struct Reader {
    db: Connection,
    opened: Instant,
    version: Option<i64>,
}

#[derive(Default)]
pub struct Monitor {
    readers: HashMap<Source, Reader>,
    failures: HashMap<Source, String>,
    last_index: Option<(i64, u64)>,
}

#[derive(Default)]
pub struct Report {
    pub scanned: usize,
    pub changed: bool,
    pub notices: Vec<String>,
}

fn version(c: &Connection) -> rusqlite::Result<i64> {
    c.query_row("PRAGMA data_version", [], |r| r.get(0))
}

impl Reader {
    fn new(path: &Path) -> Result<Self> {
        Ok(Self {
            db: open_source(path)?,
            opened: Instant::now(),
            version: None,
        })
    }
    fn changes(&mut self, tool: &str) -> Result<Option<Vec<crate::Entry>>> {
        // Compare on the same connection. Sample before reading to avoid losing
        // a commit made while the snapshot is being processed.
        let current = version(&self.db)?;
        if self.version == Some(current) {
            return Ok(None);
        }
        let entries = query(tool, &self.db)?;
        self.version = Some(current);
        Ok(Some(entries))
    }
}

impl Monitor {
    pub fn failure(&self) -> Option<String> {
        self.failures.values().next().cloned()
    }
    pub fn poll(&mut self, index: &mut Connection, files: &[Source]) -> Result<Report> {
        self.poll_since(index, files, None)
    }

    pub fn poll_since(
        &mut self,
        index: &mut Connection,
        files: &[Source],
        since: Option<i64>,
    ) -> Result<Report> {
        let mut report = Report::default();
        self.readers.retain(|k, _| files.contains(k));
        self.failures.retain(|k, _| files.contains(k));
        for source in files {
            let (tool, path) = source;
            // Bound the lifetime of handles if a tool replaces its database.
            let reader = self
                .readers
                .remove(source)
                .filter(|r| r.opened.elapsed() < Duration::from_secs(60))
                .map(Ok)
                .unwrap_or_else(|| Reader::new(path));
            let result = reader.and_then(|mut r| {
                let changes = r.changes(tool)?;
                Ok((r, changes))
            });
            match result {
                Ok((reader, changes)) => {
                    if let Some(mut entries) = changes {
                        if let Some(start) = since {
                            entries.retain(|e| {
                                e.time.is_some_and(|t| t >= start)
                                    && Path::new(&e.path).parent().is_some()
                            });
                        }
                        import(index, &entries)?;
                        report.scanned += 1;
                    }
                    self.readers.insert(source.clone(), reader);
                    if self.failures.remove(source).is_some() {
                        report.notices.push(format!("{tool} 数据源已恢复"));
                    }
                }
                Err(e) => {
                    let message = format!("{tool} 导入失败，保留历史索引：{e}");
                    if self.failures.get(source) != Some(&message) {
                        self.failures.insert(source.clone(), message.clone());
                        report.notices.push(message);
                    }
                }
            }
        }
        // External edits change data_version, our own imports change total_changes.
        let state = (version(index)?, index.total_changes());
        report.changed = self.last_index.replace(state) != Some(state);
        Ok(report)
    }
}
