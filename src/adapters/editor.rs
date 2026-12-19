//! VS Code family. Opening a folder does not prove AI use or a session date.
use super::*;
use crate::uri_path;
use std::io::Read;
pub(super) fn read(tool: &str, path: &Path) -> Result<Vec<Entry>> {
    let mut bytes = vec![];
    std::fs::File::open(path)?
        .take(1048577)
        .read_to_end(&mut bytes)?;
    if bytes.len() > 1048576 {
        return Err(Unsupported.into());
    }
    let data: serde_json::Value =
        serde_json::from_slice(bytes.strip_prefix(&[239, 187, 191]).unwrap_or(&bytes))
            .map_err(|_| Unsupported)?;
    let uri = data
        .get("folder")
        .and_then(|v| v.as_str())
        .ok_or(Unsupported)?;
    let Some(folder) = uri_path(uri) else {
        return Ok(vec![]);
    };
    if Path::new(&folder).parent().is_none() {
        return Ok(vec![]);
    }
    Ok(vec![Entry {
        tool: tool.into(),
        path: folder,
        time: None,
        playground: false,
    }])
}
