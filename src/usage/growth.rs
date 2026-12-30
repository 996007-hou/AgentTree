//! Compare against the first complete scan of this set of roots. No paths in
//! the baseline, and no second traversal to resolve a changed file's name.
use super::*;

type Owners<'a> = HashMap<Identity, (Option<&'a PathBuf>, Size)>;

pub(super) struct Baseline {
    pub(super) excluded: BTreeSet<String>,
    pub(super) at: i64,
    pub(super) files: HashMap<Identity, Size>,
    pub(super) total: Size,
}

impl Size {
    fn gain(self, old: Size) -> Self {
        Self {
            disk: self.disk.saturating_sub(old.disk),
            logical: self.logical.saturating_sub(old.logical),
        }
    }
}

// Classification is a path hint only. Check entire directory names, never the filename.
fn growth_kind(path: &Path) -> &'static str {
    folder_kind(path.parent().unwrap_or(Path::new("")))
}

pub(super) fn folder_kind(dir: &Path) -> &'static str {
    let mut kind = "other";
    for component in dir.iter().filter_map(|p| p.to_str()) {
        if component.eq_ignore_ascii_case("node_modules") {
            return "dependencies";
        }
        if [".cache", ".gradle", "__pycache__", ".next"]
            .iter()
            .any(|d| component.eq_ignore_ascii_case(d))
        {
            kind = "cache";
        } else if kind == "other"
            && ["target", "build", "dist", "obj"]
                .iter()
                .any(|d| component.eq_ignore_ascii_case(d))
        {
            kind = "build";
        }
    }
    kind
}

#[derive(Default)]
pub(super) struct Gains {
    overall: Ranking,
    categories: HashMap<&'static str, Ranking>,
}

impl Gains {
    pub(super) fn record(&mut self, base: &Baseline, path: &Path, id: Identity, size: Size) {
        let diff = size.gain(base.files.get(&id).copied().unwrap_or_default());
        if diff.disk == 0 && diff.logical == 0 {
            return;
        }
        self.overall.push(diff, id, path);
        self.categories
            .entry(growth_kind(path))
            .or_default()
            .push(diff, id, path);
    }

    fn merge(&mut self, other: &Self) {
        self.overall.merge(&other.overall);
        for (&kind, ranking) in &other.categories {
            self.categories.entry(kind).or_default().merge(ranking);
        }
    }

    fn drive_rows(&self, base: &Baseline) -> Value {
        let mut rows = self.overall.rows(base);
        rows["categories"] = Value::Object(
            self.categories
                .iter()
                .map(|(&kind, ranking)| (kind.to_owned(), ranking.rows(base)))
                .collect(),
        );
        rows
    }
}

#[derive(Default)]
struct Ranking {
    disk: Largest,
    logical: Largest,
}

impl Ranking {
    fn push(&mut self, diff: Size, id: Identity, path: &Path) {
        if diff.disk > 0 {
            self.disk.push(diff.disk, id, path);
        }
        if diff.logical > 0 {
            self.logical.push(diff.logical, id, path);
        }
    }
    fn merge(&mut self, other: &Self) {
        for (target, source) in [
            (&mut self.disk, &other.disk),
            (&mut self.logical, &other.logical),
        ] {
            for (bytes, id, path) in &source.0 {
                target.push(*bytes, *id, path)
            }
        }
    }
    fn rows(&self, base: &Baseline) -> Value {
        let top = |files: &Largest, disk: bool| {
            files
                .0
                .iter()
                .rev()
                .map(|(bytes, id, path)| {
                    let before = base
                        .files
                        .get(id)
                        .map(|v| if disk { v.disk } else { v.logical });
                    json!({"path":path.to_string_lossy(),"bytes":bytes,"before":before,"kind":growth_kind(path)})
                })
                .collect::<Vec<_>>()
        };
        json!({"disk":top(&self.disk,true),"logical":top(&self.logical,false)})
    }
}

impl Baseline {
    pub(super) fn new(owners: &Owners, total: Size) -> Self {
        Self {
            excluded: BTreeSet::new(),
            at: chrono::Utc::now().timestamp_millis(),
            total,
            files: owners.iter().map(|(&id, &(_, size))| (id, size)).collect(),
        }
    }
    pub(super) fn compare(
        &self,
        sources: &HashMap<PathBuf, Snapshot>,
        owners: &Owners,
        total: Size,
    ) -> Value {
        let mut all = Ranking::default();
        let mut drives = HashMap::<String, Gains>::new();
        let mut roots = serde_json::Map::new();
        for source in sources.values() {
            for (path, group) in &source.groups {
                if group.skipped > group.links {
                    continue;
                }
                all.merge(&group.gains.overall);
                if let Some(drive) = path.to_string_lossy().get(..2) {
                    drives
                        .entry(drive.to_ascii_uppercase())
                        .or_default()
                        .merge(&group.gains);
                }
                roots.insert(
                    path.to_string_lossy().into_owned(),
                    group.gains.overall.rows(self),
                );
            }
        }
        let mut added = Size::default();
        for (id, (_, size)) in owners {
            added.add(size.gain(self.files.get(id).copied().unwrap_or_default()));
        }
        // Net = positive deltas minus all files that shrank or left the scope.
        let mut combined = self.total;
        combined.add(added);
        let removed = combined.gain(total);
        let drives = drives
            .into_iter()
            .map(|(k, v)| (k, v.drive_rows(self)))
            .collect::<serde_json::Map<_, _>>();
        json!({"drives":drives,"at":self.at,"added":added.value(),"removed":removed.value(),"top":all.rows(self),"roots":roots})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hints_match_directories_and_use_stable_precedence() {
        assert_eq!(growth_kind(Path::new("C:/demo/rebuild/target")), "other");
        assert_eq!(growth_kind(Path::new("C:/demo/Target/out")), "build");
        assert_eq!(growth_kind(Path::new("C:/demo/.cache/build/out")), "cache");
        assert_eq!(
            growth_kind(Path::new("C:/demo/node_modules/.cache/out")),
            "dependencies"
        );
    }
}
