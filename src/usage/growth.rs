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

#[derive(Default)]
pub(super) struct Gains {
    disk: Largest,
    logical: Largest,
}

impl Gains {
    pub(super) fn record(&mut self, base: &Baseline, path: &Path, id: Identity, size: Size) {
        let diff = size.gain(base.files.get(&id).copied().unwrap_or_default());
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
                    json!({"path":path.to_string_lossy(),"bytes":bytes,"before":before})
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
        let mut all = Gains::default();
        let mut drives = HashMap::<String, Gains>::new();
        let mut roots = serde_json::Map::new();
        for source in sources.values() {
            for (path, group) in &source.groups {
                if group.skipped > group.links {
                    continue;
                }
                all.merge(&group.gains);
                if let Some(drive) = path.to_string_lossy().get(..2) {
                    drives
                        .entry(drive.to_ascii_uppercase())
                        .or_default()
                        .merge(&group.gains);
                }
                roots.insert(path.to_string_lossy().into_owned(), group.gains.rows(self));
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
            .map(|(k, v)| (k, v.rows(self)))
            .collect::<serde_json::Map<_, _>>();
        json!({"drives":drives,"at":self.at,"added":added.value(),"removed":removed.value(),"top":all.rows(self),"roots":roots})
    }
}
