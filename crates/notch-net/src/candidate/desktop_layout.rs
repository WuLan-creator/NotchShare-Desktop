//! Optional layout information travels on the existing authenticated LAN heartbeat.
//! It does not contain keyboard permissions, host names, screen content or input.
use super::*;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Tile {
    id: String,
    x: i32,
    y: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Board {
    clock: u64,
    origin: String,
    screens: Vec<Tile>,
}

impl Board {
    pub(super) fn parse(value: &Value) -> Result<Self> {
        let board: Self = serde_json::from_value(value.clone()).map_err(|_| "kvm_limit")?;
        if !(2..=9).contains(&board.screens.len())
            || !(1..=9_007_199_254_740_991).contains(&board.clock)
            || !board.screens.iter().any(|v| v.id == board.origin)
        {
            return Err("kvm_limit".into());
        }
        for (index, tile) in board.screens.iter().enumerate() {
            if tile.id.len() != 64
                || !tile.id.bytes().all(|c| c.is_ascii_hexdigit())
                || !(-1600..=1600).contains(&tile.x)
                || !(-1000..=1000).contains(&tile.y)
                || board.screens[..index].iter().any(|other| {
                    other.id == tile.id
                        || (other.x.abs_diff(tile.x) < 160 && other.y.abs_diff(tile.y) < 100)
                })
            {
                return Err("kvm_limit".into());
            }
        }
        // Reject separated islands and corner-only contacts as well as overlaps.
        let mut seen = vec![false; board.screens.len()];
        seen[0] = true;
        for _ in 1..board.screens.len() {
            for (i, a) in board.screens.iter().enumerate() {
                if !seen[i] {
                    continue;
                }
                for (j, b) in board.screens.iter().enumerate() {
                    let dx = a.x.abs_diff(b.x);
                    let dy = a.y.abs_diff(b.y);
                    if (dx == 160 && dy <= 80) || (dy == 100 && dx <= 140) {
                        seen[j] = true;
                    }
                }
            }
        }
        if seen.contains(&false) {
            return Err("kvm_limit".into());
        }
        Ok(board)
    }
}

#[derive(Debug, Clone, Serialize)]
pub(super) struct InputStatus {
    enabled: bool,
    board: Option<Board>,
}

impl InputStatus {
    pub(super) fn received(value: &Value) -> Option<Self> {
        let enabled = value["enabled"].as_bool()?;
        let board = if enabled && value["board"].is_object() {
            Board::parse(&value["board"]).ok()
        } else {
            None
        };
        Some(Self { enabled, board })
    }
    pub(super) fn published(enabled: bool, board: &Option<Board>) -> Self {
        Self {
            enabled,
            board: if enabled { board.clone() } else { None },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_bounded_connected_layouts_are_accepted() {
        let a = "a".repeat(64);
        let b = "b".repeat(64);
        let mut wire = json!({"enabled":true, "board":{"clock":1,"origin":a,"screens":[
            {"id":a, "x":0,"y":0},{"id":b,"x":160,"y":-40}
        ]}});
        assert!(Board::parse(&wire["board"]).is_ok());
        wire["enabled"] = json!(false);
        assert!(InputStatus::received(&wire).is_some_and(|s| s.board.is_none()));
        for (x, y) in [
            (0, 0),
            (159, 0),
            (161, 0),
            (160, 100),
            (160, 81),
            (i32::MIN, 0),
        ] {
            wire["board"]["screens"][1]["x"] = json!(x);
            wire["board"]["screens"][1]["y"] = json!(y);
            assert!(Board::parse(&wire["board"]).is_err());
        }
        wire["board"]["screens"][1] = json!({"id":a, "x":0,"y":100});
        assert!(Board::parse(&wire["board"]).is_err());
    }
}
