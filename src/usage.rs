//! Windows metadata-only accounting. No file contents are read.
mod batch;
mod growth;
mod saved;
pub use saved::{keep_growth, set_keep_growth};
use std::sync::Mutex;

#[derive(Default)]
struct Progress {
    total: usize,
    done: usize,
    files: usize,
    active: HashMap<std::thread::ThreadId, (PathBuf, usize)>,
}
static PROGRESS: std::sync::LazyLock<Mutex<Progress>> = std::sync::LazyLock::new(Default::default);
pub fn progress() -> Value {
    let p = PROGRESS.lock().unwrap();
    let files = p.files + p.active.values().map(|v| v.1).sum::<usize>();
    let paths = p
        .active
        .values()
        .map(|v| v.0.to_string_lossy())
        .collect::<Vec<_>>();
    json!({"files":files,"paths":paths,"total":p.total,"done":p.done})
}

use growth::{Baseline, Gains};
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    fs,
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT},
    Storage::FileSystem::*,
    System::Threading::WaitForSingleObject,
};

type Identity = (u64, [u8; 16]);
#[derive(Default, Copy, Clone, PartialEq)]
struct Size {
    logical: u64,
    disk: u64,
}
impl Size {
    fn add(&mut self, v: Self) {
        self.logical += v.logical;
        self.disk += v.disk
    }
    fn value(self) -> Value {
        json!({"logical":self.logical,"disk":self.disk})
    }
}
fn measure(path: &Path) -> Option<(Identity, Size)> {
    let file = fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .ok()?;
    let mut id = FILE_ID_INFO::default();
    let mut data = FILE_STANDARD_INFO::default();
    // Both outputs match the requested information classes and live until the calls return.
    unsafe {
        if GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileIdInfo,
            (&raw mut id).cast(),
            size_of::<FILE_ID_INFO>() as u32,
        ) == 0
            || GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileStandardInfo,
                (&raw mut data).cast(),
                size_of::<FILE_STANDARD_INFO>() as u32,
            ) == 0
        {
            return None;
        }
    }
    Some((
        (id.VolumeSerialNumber, id.FileId.Identifier),
        Size {
            logical: data.EndOfFile.try_into().ok()?,
            disk: data.AllocationSize.try_into().ok()?,
        },
    ))
}

// Bounded, non-recursive diagnostics. Never retain names of temporary files.
pub(crate) fn pressure_usage(
    root: &Path,
    temp: Option<&Path>,
    files: &mut serde_json::Map<String, Value>,
) -> Option<Value> {
    let mut seen = HashSet::new();
    let ((volume, _), entries) = batch::limited(root, 4096)?;
    {
        for e in entries {
            let name = e.path.file_name()?.to_string_lossy().to_ascii_lowercase();
            if let Some(item) = files.get_mut(&name)
                && let Some((id, size)) = e.value
                && item["bytes"].as_u64() == Some(size.logical)
                && seen.insert(id)
            {
                item["disk"] = json!(size.disk);
            }
        }
    }
    let temp = temp?;
    if temp == root
        || fs::symlink_metadata(temp).ok()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    {
        return None;
    }
    let ((temp_volume, scope), entries) = batch::limited(temp, 4096)?;
    if volume != temp_volume || scope == [0; 16] {
        return None;
    }
    let mut bytes = 0u64;
    for e in entries {
        if e.attrs & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            continue;
        }
        let (id, size) = e.value?;
        if seen.insert(id) {
            bytes = bytes.checked_add(size.disk)?;
        }
    }
    Some(json!({"scope":scope,"disk":bytes}))
}

struct Watch(isize);
impl Drop for Watch {
    fn drop(&mut self) {
        // Each owned handle is closed exactly once.
        unsafe {
            FindCloseChangeNotification(self.0 as HANDLE);
        }
    }
}
impl Watch {
    fn new(p: &Path) -> Option<Self> {
        let path: Vec<_> = p.as_os_str().encode_wide().chain([0]).collect();
        let flags = FILE_NOTIFY_CHANGE_FILE_NAME
            | FILE_NOTIFY_CHANGE_DIR_NAME
            | FILE_NOTIFY_CHANGE_LAST_WRITE
            | FILE_NOTIFY_CHANGE_SIZE
            | FILE_NOTIFY_CHANGE_ATTRIBUTES;
        // path is a NUL-terminated buffer kept alive across this call.
        let h = unsafe { FindFirstChangeNotificationW(path.as_ptr(), 1, flags) };
        (h != INVALID_HANDLE_VALUE).then(|| Self(h as isize))
    }
    fn dirty(&self) -> Option<bool> {
        let h = self.0 as HANDLE;
        // No outstanding waits: only the mutex-protected cache uses this handle.
        unsafe {
            match WaitForSingleObject(h, 0) {
                WAIT_TIMEOUT => Some(false),
                WAIT_OBJECT_0 if FindNextChangeNotification(h) != 0 => Some(true),
                _ => None,
            }
        }
    }
}

// Keep only the largest candidates per root. Full file paths never enter SQLite.
#[derive(Default)]
struct Largest(BTreeSet<(u64, Identity, PathBuf)>);
impl Largest {
    fn push(&mut self, bytes: u64, id: Identity, path: &Path) {
        if self.0.len() == 10 && self.0.first().unwrap().0 >= bytes {
            return;
        }
        if self.0.iter().any(|(_, k, _)| *k == id) {
            return;
        }
        self.0.insert((bytes, id, path.to_owned()));
        if self.0.len() > 10 {
            self.0.pop_first();
        }
    }
}

// Keep bounded per-category rankings in memory. Only return individual rows on request.
#[derive(Default)]
struct Category {
    disk: u64,
    count: usize,
    top: Largest,
}
impl Category {
    fn add(&mut self, path: &Path, id: Identity, disk: u64) {
        self.disk += disk;
        self.count += 1;
        self.top.push(disk, id, path);
    }
    fn summary(&self) -> Value {
        let mut summary = json!({"disk":self.disk,"count":self.count});
        if let Some((bytes, _, path)) = self.top.0.last() {
            summary["largest"] = json!(bytes);
            summary["path"] = json!(path.to_string_lossy());
        }
        summary
    }
}

fn project_kind(folder: &'static str, path: &Path) -> &'static str {
    if folder != "other" {
        return folder;
    }
    let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
        return "other";
    };
    if [
        "rs", "js", "jsx", "ts", "tsx", "py", "c", "h", "cpp", "hpp", "cs", "java", "go", "swift",
        "kt", "html", "css", "vue", "rb", "php", "ps1", "sh", "sql", "dart", "lua", "svelte",
        "scala",
    ]
    .iter()
    .any(|s| ext.eq_ignore_ascii_case(s))
    {
        "source"
    } else {
        "other"
    }
}

#[derive(Default)]
struct Group {
    categories: HashMap<&'static str, Category>,
    gains: Gains,
    files: HashMap<Identity, Size>,
    skipped: usize,
    links: usize,
    disk: Largest,
    logical: Largest,
}
impl Group {
    fn record(
        &mut self,
        p: &Path,
        id: Identity,
        size: Size,
        base: Option<&Baseline>,
        folder: Option<&'static str>,
    ) {
        if let Some(base) = base {
            self.gains.record(base, p, id, size);
        }
        if self.files.insert(id, size).is_none()
            && let Some(folder) = folder
        {
            self.categories
                .entry(project_kind(folder, p))
                .or_default()
                .add(p, id, size.disk);
        }
        if self.files.len().is_multiple_of(512)
            && let Some(active) = PROGRESS
                .lock()
                .unwrap()
                .active
                .get_mut(&std::thread::current().id())
        {
            active.1 = self.files.len();
        }
        self.disk.push(size.disk, id, p);
        self.logical.push(size.logical, id, p);
    }
    fn scan(root: &Path) -> Self {
        Self::walk(root, true, None, false)
    }
    fn walk(root: &Path, batch_mode: bool, base: Option<&Baseline>, profile: bool) -> Self {
        let mut group = Self::default();
        let mut stack = vec![(root.to_owned(), None)];
        while let Some((p, parent_kind)) = stack.pop() {
            let Ok(meta) = fs::symlink_metadata(&p) else {
                group.skipped += 1;
                continue;
            };
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                group.skipped += 1;
                group.links += 1;
                continue;
            }
            if meta.is_dir() {
                let folder = profile
                    .then(|| growth::folder_kind(p.strip_prefix(root).unwrap_or(Path::new(""))));
                if batch_mode && let Some(entries) = batch::entries(&p) {
                    for e in entries {
                        if e.attrs & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                            group.skipped += 1;
                            group.links += 1;
                        } else if e.attrs & FILE_ATTRIBUTE_DIRECTORY != 0 {
                            stack.push((e.path, folder));
                        } else if let Some((id, size)) = e.value {
                            if group.files.get(&id).is_some_and(|old| *old != size) {
                                return Self::walk(root, false, base, profile);
                            }
                            group.record(&e.path, id, size, base, folder);
                        } else {
                            group.skipped += 1
                        }
                    }
                    continue;
                }
                let Ok(entries) = fs::read_dir(p) else {
                    group.skipped += 1;
                    continue;
                };
                for e in entries {
                    match e {
                        Ok(child) => stack.push((child.path(), folder)),
                        Err(_) => group.skipped += 1,
                    }
                }
            } else if let Some((id, size)) = measure(&p) {
                group.record(&p, id, size, base, parent_kind);
            } else {
                group.skipped += 1
            }
        }
        group
    }
}

struct Snapshot {
    watch: Option<Watch>,
    groups: Vec<(PathBuf, Group)>,
    skipped: usize,
    checked: Instant,
    available: bool,
}
impl Snapshot {
    fn scan(path: &Path, children: bool, watch: Option<Watch>, base: Option<&Baseline>) -> Self {
        let worker = std::thread::current().id();
        PROGRESS
            .lock()
            .unwrap()
            .active
            .insert(worker, (path.to_owned(), 0));
        let mut groups = Vec::new();
        let mut skipped = 0;
        let available = path.is_dir();
        if children {
            match fs::read_dir(path) {
                Ok(dir) => {
                    for entry in dir {
                        match entry {
                            Ok(e) => groups.push((e.path(), Group::scan(&e.path()))),
                            Err(_) => skipped += 1,
                        }
                    }
                }
                Err(_) => skipped += 1,
            }
        } else {
            groups.push((path.to_owned(), Group::walk(path, true, base, true)))
        }
        {
            let mut p = PROGRESS.lock().unwrap();
            p.active.remove(&worker);
            p.done += 1;
            p.files += groups.iter().map(|(_, g)| g.files.len()).sum::<usize>();
        }
        Self {
            watch,
            groups,
            skipped,
            checked: Instant::now(),
            available,
        }
    }
}

#[derive(Default)]
pub struct Cache {
    track: bool,
    base: Option<Baseline>,
    children: bool,
    sources: HashMap<PathBuf, Snapshot>,
}
impl Cache {
    pub fn tracking() -> Self {
        Self {
            track: true,
            ..Default::default()
        }
    }
    /// Read one category from the current scan without traversing the filesystem.
    pub fn profile_files(&self, root: &Path, kind: &str) -> Option<Value> {
        if self.children || !self.track {
            return None;
        }
        let source = self.sources.get(root)?;
        let (_, group) = source.groups.first()?;
        let category = group.categories.get(kind)?;
        let rows=category.top.0.iter().rev().map(|(bytes,id,path)| {
            json!({"path":path.to_string_lossy(),"disk":bytes,"logical":group.files[id].logical})
        }).collect::<Vec<_>>();
        Some(
            json!({"files":rows,"disk":category.disk,"count":category.count,"incomplete":group.skipped>group.links}),
        )
    }
    // Top-level paths are already filtered to the active tool and drive.
    pub fn poll(&mut self, paths: &[PathBuf], children: bool, force: bool) -> Option<Value> {
        self.poll_inner(paths, children, force, None)
    }
    fn poll_inner(
        &mut self,
        paths: &[PathBuf],
        children: bool,
        force: bool,
        restored: Option<Baseline>,
    ) -> Option<Value> {
        if children != self.children {
            self.sources.clear();
            self.children = children;
        }
        let active: HashSet<_> = paths.iter().collect();
        if children
            || active.len() != self.sources.len()
            || self.sources.keys().any(|p| !active.contains(p))
        {
            self.base = restored;
        }
        let mut changed = force || active.len() != self.sources.len();

        self.sources.retain(|p, _| active.contains(p));
        let mut jobs = Vec::new();
        for p in active {
            let mut watch = None;
            if let Some(old) = self.sources.get_mut(p) {
                let dirty = old.watch.as_ref().and_then(Watch::dirty);
                let timeout = if dirty.is_some() { 300 } else { 10 };
                let unchanged = dirty == Some(false) || old.watch.is_none();
                if !force
                    && unchanged
                    && old.available == p.is_dir()
                    && old.checked.elapsed() < Duration::from_secs(timeout)
                {
                    continue;
                }
                if dirty == Some(true) {
                    watch = old.watch.take()
                }
            }
            // Arm before enumerating so changes during a long traversal trigger a follow-up.
            let watch = watch.or_else(|| Watch::new(p));
            jobs.push((p, watch));
            changed = true;
        }
        // Limit parallel directory enumeration. No per-file tasks, and no
        // workers at all for idle polls or single-root updates.
        let base = self.base.as_ref();
        *PROGRESS.lock().unwrap() = Progress {
            total: jobs.len(),
            ..Default::default()
        };
        if jobs.len() > 1 {
            let workers = jobs.len().min(3);
            let pending = std::sync::Mutex::new(jobs);
            std::thread::scope(|scope| {
                let mut handles = Vec::new();
                for _ in 0..workers {
                    handles.push(scope.spawn(|| {
                        let mut done = Vec::new();
                        loop {
                            let job = pending.lock().unwrap().pop();
                            let Some((p, watch)) = job else { break };
                            done.push((p.clone(), Snapshot::scan(p, children, watch, base)));
                        }
                        done
                    }));
                }
                for handle in handles {
                    self.sources.extend(handle.join().unwrap());
                }
            });
        } else if let Some((p, watch)) = jobs.pop() {
            self.sources
                .insert(p.clone(), Snapshot::scan(p, children, watch, base));
        }
        if changed {
            self.reconcile();
        }
        changed.then(|| self.report())
    }

    // A directory entry can lag behind a write through another hard link.
    // When aliases disagree, remeasure the affected groups through file handles.
    fn reconcile(&mut self) {
        if self.sources.len() == 1 && !self.children {
            return;
        }
        let mut seen = HashMap::new();
        let mut conflicts = HashSet::new();
        for source in self.sources.values() {
            for (path, group) in &source.groups {
                for (id, size) in &group.files {
                    let (first, prev) = seen.entry(id).or_insert((path, size));
                    if *prev != size {
                        conflicts.insert((*first).clone());
                        conflicts.insert(path.clone());
                    }
                }
            }
        }
        if !conflicts.is_empty() {
            for source in self.sources.values_mut() {
                for (path, group) in &mut source.groups {
                    if conflicts.contains(path) {
                        *group = Group::walk(path, false, self.base.as_ref(), !self.children)
                    }
                }
            }
        }
    }
    fn report(&mut self) -> Value {
        let excluded: BTreeSet<_> = self
            .sources
            .iter()
            .filter(|(_, s)| s.groups.iter().any(|(_, g)| g.skipped > g.links))
            .map(|(p, _)| crate::key(&p.to_string_lossy()))
            .collect();
        // A partial baseline must never count newly readable roots as new files.
        if self.track
            && excluded.len() < self.sources.len()
            && self
                .base
                .as_ref()
                .is_some_and(|b| !b.excluded.is_empty() && b.excluded != excluded)
        {
            self.base = None;
        }
        if self.track && self.base.is_none() {
            for snapshot in self.sources.values_mut() {
                for (_, g) in &mut snapshot.groups {
                    g.gains = Gains::default();
                }
            }
        }
        let mut owners: HashMap<Identity, (Option<&PathBuf>, Size)> = HashMap::new();
        let mut rows = HashMap::new();
        // Keep membership only for multiply referenced files, then collapse equal sets.
        let mut overlaps = HashMap::<Identity, Vec<&PathBuf>>::new();
        let mut by_drive = HashMap::<String, u64>::new();
        let mut skipped = 0;
        let mut unwatched = 0;
        let mut links = 0;
        let (mut disk, mut logical) = (Largest::default(), Largest::default());
        let mut ordered = self.sources.iter().collect::<Vec<_>>();
        ordered.sort_unstable_by_key(|(path, _)| *path);
        for (_, source) in ordered {
            skipped += source.skipped;
            unwatched += usize::from(source.watch.is_none());
            for (path, group) in &source.groups {
                let mut sum = Size::default();
                let drive = path
                    .to_string_lossy()
                    .get(..2)
                    .unwrap_or_default()
                    .to_ascii_uppercase();
                let drive_bytes = by_drive.entry(drive).or_default();
                skipped += group.skipped;
                links += group.links;
                for (target, source) in [(&mut disk, &group.disk), (&mut logical, &group.logical)] {
                    for (bytes, id, path) in &source.0 {
                        target.push(*bytes, *id, path)
                    }
                }
                for (&id, &size) in &group.files {
                    sum.add(size);
                    owners
                        .entry(id)
                        .and_modify(|o| {
                            if self.track {
                                let paths = overlaps.entry(id).or_default();
                                if let Some(first) = o.0 {
                                    paths.push(first);
                                }
                                paths.push(path);
                            }
                            o.0 = None;
                        })
                        .or_insert_with(|| {
                            *drive_bytes += size.disk;
                            (Some(path), size)
                        });
                }
                rows.insert(
                    path,
                    (
                        sum,
                        Size::default(),
                        group.skipped,
                        group.links,
                        group.files.len(),
                        source.watch.is_none(),
                        &group.categories,
                    ),
                );
            }
        }
        let mut total = Size::default();
        let mut shared = Size::default();
        for (owner, size) in owners.values() {
            total.add(*size);
            if let Some(p) = owner {
                rows.get_mut(p).unwrap().1.add(*size)
            } else {
                shared.add(*size)
            }
        }
        let mut sets = HashMap::<Vec<&PathBuf>, (Size, usize)>::new();
        for (id, paths) in overlaps {
            let entry = sets.entry(paths).or_default();
            entry.0.add(owners[&id].1);
            entry.1 += 1;
        }
        let overlaps = sets
            .into_iter()
            .map(|(paths, (size, count))| json!({"paths":paths,"size":size.value(),"count":count}))
            .collect::<Vec<_>>();
        let items=rows.into_iter().map(|(p,(size,exclusive,missing,links,count,unwatched,categories))|{
            let profile=categories.iter().map(|(&kind,c)| (kind.to_owned(),c.summary())).collect::<serde_json::Map<_,_>>();
            json!({"profile":profile,"path":p.to_string_lossy(),"size":size.value(),"exclusive":exclusive.value(),"skipped":missing,"links":links,"count":count,"unwatched":unwatched})
        }).collect::<Vec<_>>();
        let top = |files: Largest| {
            files
                .0
                .into_iter()
                .rev()
                .map(|(bytes, _, path)| json!({"path":path.to_string_lossy(),"bytes":bytes}))
                .collect::<Vec<_>>()
        };
        let mut growth = Value::Null;
        if self.track && !self.children && excluded.len() < self.sources.len() {
            // Growth has a narrower scope than the overall usage report.
            let mut total = total;
            if !excluded.is_empty() {
                // Keep shared identities with at least one complete owner.
                owners.clear();
                total = Size::default();
                for (_, g) in self
                    .sources
                    .values()
                    .flat_map(|s| &s.groups)
                    .filter(|(_, g)| g.skipped == g.links)
                {
                    for (&id, &size) in &g.files {
                        if owners.insert(id, (None, size)).is_none() {
                            total.add(size);
                        }
                    }
                }
            }
            let base = self.base.get_or_insert_with(|| Baseline {
                excluded: excluded.clone(),
                ..Baseline::new(&owners, total)
            });
            growth = base.compare(&self.sources, &owners, total);
            if base.excluded != excluded {
                growth["removed"] = Value::Null;
            }
        }
        json!({"overlaps":overlaps,"byDrive":by_drive,"growth":growth,"total":total.value(),"shared":shared.value(),"count":owners.len(),"skipped":skipped,"items":items,"unwatched":unwatched,
            "incomplete":skipped>links,"largest":{"disk":top(disk),"logical":top(logical)}})
    }
}

#[cfg(test)]
mod pressure_tests {
    use super::*;
    #[test]
    fn shallow_usage_deduplicates_links_and_ignores_subfolders() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let temp = root.join("temp");
        fs::create_dir(&temp).unwrap();
        let file = temp.join("example");
        fs::write(&file, [0; 16384]).unwrap();
        fs::hard_link(&file, temp.join("alias")).unwrap();
        fs::create_dir(temp.join("nested")).unwrap();
        fs::write(temp.join("nested/other"), [1; 32768]).unwrap();
        let mut files = serde_json::Map::new();
        let result = pressure_usage(root, Some(&temp), &mut files).unwrap();
        assert_eq!(result["disk"], measure(&file).unwrap().1.disk);
        assert!(!result.to_string().contains("example"));
        assert!(batch::limited(&temp, 1).is_none());
        assert!(pressure_usage(root, Some(root), &mut files).is_none());
    }
}
