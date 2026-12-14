use crate::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Preferences {
    pub tray: bool,
    pub interval: u64,
    pub threshold_mb: u64,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            tray: false,
            interval: 30,
            threshold_mb: 0,
        }
    }
}

impl Preferences {
    pub fn parse(value: &Value) -> Result<Self> {
        let tray = value["tray"].as_bool().ok_or("请选择窗口关闭方式")?;
        let interval = value["interval"]
            .as_u64()
            .filter(|n| matches!(n, 10 | 30 | 60 | 300))
            .ok_or("请选择有效采样间隔")?;
        let threshold_mb = value["threshold"]
            .as_u64()
            .filter(|n| *n <= 1_048_576)
            .ok_or("增长阈值应为 0 至 1048576 MB 的整数")?;
        Ok(Self {
            tray,
            interval,
            threshold_mb,
        })
    }
    pub fn load(db: &Connection) -> Result<Self> {
        db.execute_batch("CREATE TABLE IF NOT EXISTS preferences(id INTEGER PRIMARY KEY CHECK(id=1), tray INTEGER NOT NULL, seconds INTEGER NOT NULL, threshold INTEGER NOT NULL);")?;
        let value=db.query_row("SELECT tray,seconds,threshold FROM preferences WHERE id=1",[],|r|Ok(json!({"tray":r.get::<_,bool>(0)?,"interval":r.get::<_,u64>(1)?,"threshold":r.get::<_,u64>(2)?}))).optional()?;
        value
            .as_ref()
            .map(Self::parse)
            .transpose()
            .map(Option::unwrap_or_default)
    }
    pub fn save(&self, db: &Connection) -> Result<()> {
        db.execute(
            "INSERT OR REPLACE INTO preferences VALUES(1,?,?,?)",
            params![self.tray, self.interval, self.threshold_mb],
        )?;
        Ok(())
    }
}

pub fn growth(report: &Value, threshold_mb: u64) -> Option<u64> {
    if threshold_mb == 0 || report["incomplete"] == true {
        return None;
    }
    let h = &report["history"];
    let now = h["now"].as_i64()?;
    let start = h["points"]
        .as_array()?
        .iter()
        .find(|p| p["ms"].as_i64().is_some_and(|ms| ms >= now - 3_600_000))?;
    let delta = report["total"]["disk"]
        .as_u64()?
        .saturating_sub(start["disk"].as_u64()?);
    (delta >= threshold_mb * 1_048_576).then_some(delta)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn defaults_validation_and_storage() {
        let db = Connection::open_in_memory().unwrap();
        assert_eq!(Preferences::load(&db).unwrap(), Preferences::default());
        let prefs = Preferences::parse(&json!({"tray":true,"interval":10,"threshold":1})).unwrap();
        prefs.save(&db).unwrap();
        assert_eq!(Preferences::load(&db).unwrap(), prefs);
        assert!(Preferences::parse(&json!({"tray":true,"interval":0,"threshold":-1})).is_err());
    }
    #[test]
    fn growth_requires_comparable_recent_samples() {
        let mut report = json!({"total":{"disk":2097152},"history":{"now":4000000,"points":[{"ms":1,"disk":0},{"ms":3900000,"disk":1048576}]}});
        assert_eq!(growth(&report, 0), None);
        assert_eq!(growth(&report, 2), None);
        assert_eq!(growth(&report, 1), Some(1048576));
        report["incomplete"] = json!(true);
        assert_eq!(growth(&report, 1), None);
    }
}
