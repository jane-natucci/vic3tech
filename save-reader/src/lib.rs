//! Reads a melted (plaintext) Victoria 3 save for vic3tech, compiled to WebAssembly and run in the visitor's browser
//! by vic3/save-worker.js. Nothing is uploaded anywhere.
//!
//! The worker feeds the file in as it streams off the disk (`Reader::feed`), then asks for what was found
//! (`Reader::finish`): the raw records of the handful of sections the page uses, as JSON. The worker's own
//! `summarize` turns those into the per-country summary the page shows.
//!
//! This is a port of the JavaScript reader it replaced, rule for rule, so the two give the same summary for the
//! same save (checked on real saves; see README.md). A melted save is 100-300+ MB, most of it pops, so only the
//! sections below are looked at. All of them are `<section>={ database={ <id>={ key=value ... } } }`, which the game
//! writes with one tab per nesting level, so an entry is recognised by its indentation alone:
//!
//! ```text
//!   \t\t<id>={          entry start          \t\t}   entry end
//!   \t\t\tkey=value     entry field          \t\t\tkey={ ... \t\t\t}  block
//! ```
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use wasm_bindgen::prelude::*;

#[derive(Clone, Copy, PartialEq)]
enum Section {
    Date, PlayerManager, CountryManager, Technology, States, BuildingManager, CombatUnits, Formations,
    ShipTemplates, Ships, Market, Treaties, TreatyArticles, Laws,
}

fn section(name: &str) -> Option<Section> {
    use Section::*;
    Some(match name {
        "date" => Date,
        "player_manager" => PlayerManager,
        "country_manager" => CountryManager,
        "technology" => Technology,
        "states" => States,
        "building_manager" => BuildingManager,
        "new_combat_unit_manager" => CombatUnits,
        "military_formation_manager" => Formations,
        "ship_templates_manager" => ShipTemplates,
        "ship_manager" => Ships,
        "market_manager" => Market,
        "treaty_manager" => Treaties,
        "treaty_article_manager" => TreatyArticles,
        "laws" => Laws,
        _ => return None,
    })
}

// Blocks inside an entry whose contents we need (everything else is skipped).
const BLOCKS: [&str; 7] = ["acquired_technologies", "prestige", "gdp", "provinces", "versions", "inputs", "trade"];

// An entry's field: a value (`key=value`), or the trimmed lines of a block we keep (`key={ ... }`).
enum Field {
    Text(String),
    Lines(Vec<String>),
}
type Entry = HashMap<String, Field>;

#[derive(Default)]
struct Out {
    date: Option<String>,
    player_country: Option<String>,
    countries: Map<String, Value>,    // id -> { tag, capital, type, prestige, gdp }
    techs: Map<String, Value>,        // country id -> [tech]
    states: Map<String, Value>,       // id -> { country, region, arable_land, provinces, trade }
    buildings: Vec<Value>,            // { state, building, levels }
    units: Vec<Value>,                // { country, type, manpower }
    formations: Map<String, Value>,   // id -> { country, type }
    ship_versions: Map<String, Value>, // version -> { type, country }
    ships: Vec<Value>,                // { fleet, version }
    prices: Vec<Value>,               // world-market price history per market channel (oldest -> newest)
    treaties: Map<String, Value>,     // id -> { first, second, since, days }
    articles: Vec<Value>,             // { article, treaty, source, target, goods, quantity }
    laws: Map<String, Value>,         // country id -> [{ id, since }], active laws only
}

#[wasm_bindgen]
#[derive(Default)]
pub struct Reader {
    rest: Vec<u8>, // the start of a line the last chunk cut off
    section: Option<Section>,
    entry: Option<Entry>,
    block: Option<String>,
    block_lines: Vec<String>,
    price_channel: Option<usize>,
    in_prices: bool,
    out: Out,
}

#[wasm_bindgen]
impl Reader {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Reader {
        Reader::default()
    }

    /// The next piece of the file, as it comes off the disk: any number of bytes, cut anywhere.
    pub fn feed(&mut self, chunk: &[u8]) {
        let mut start = 0;
        while let Some(n) = chunk[start..].iter().position(|&b| b == b'\n') {
            let end = start + n;
            if self.rest.is_empty() {
                self.handle(&String::from_utf8_lossy(&chunk[start..end]));
            } else {
                let mut line = std::mem::take(&mut self.rest);
                line.extend_from_slice(&chunk[start..end]);
                self.handle(&String::from_utf8_lossy(&line));
            }
            start = end + 1;
        }
        self.rest.extend_from_slice(&chunk[start..]);
    }

    /// Everything found, as JSON (see `Out`). Fields the save doesn't have are left out, as the JavaScript reader
    /// left them undefined.
    pub fn finish(&mut self) -> String {
        if !self.rest.is_empty() {
            let line = std::mem::take(&mut self.rest);
            self.handle(&String::from_utf8_lossy(&line));
        }
        let o = std::mem::take(&mut self.out);
        json!({
            "date": o.date, "playerCountry": o.player_country, "countries": o.countries, "techs": o.techs,
            "states": o.states, "buildings": o.buildings, "units": o.units, "formations": o.formations,
            "shipVersions": o.ship_versions, "ships": o.ships, "prices": o.prices, "treaties": o.treaties,
            "articles": o.articles, "laws": o.laws,
        })
        .to_string()
    }
}

impl Reader {
    fn handle(&mut self, line: &str) {
        let b = line.as_bytes();
        if b.first() != Some(&b'\t') {
            // top level: `name=...` opens a section (or is the date); anything else ends the entry
            let n = b.iter().take_while(|c| c.is_ascii_alphanumeric() || **c == b'_').count();
            if n > 0 && b.get(n) == Some(&b'=') {
                let key = &line[..n];
                self.section = section(key);
                if key == "date" {
                    self.out.date = Some(js_trim(&line[n + 1..]).to_string());
                }
            }
            self.entry = None;
            self.block = None;
            return;
        }
        let Some(sec) = self.section else { return };

        // market_manager.world_market.price_trend.channels.<n>.values={ ... }: one channel per world-market good,
        // 52 samples 28 days apart, oldest first. (Its database only holds each market's owner.)
        if sec == Section::Market {
            if let Some(ch) = price_channel(line) {
                self.price_channel = Some(ch);
            } else if line == "\t\t\t\t\tvalues={" {
                self.in_prices = true;
            } else if self.in_prices && js_trim(line) == "}" {
                self.in_prices = false;
            } else if self.in_prices {
                if let Some(ch) = self.price_channel {
                    if self.out.prices.len() <= ch {
                        self.out.prices.resize(ch + 1, Value::Null);
                    }
                    let slot = &mut self.out.prices[ch];
                    if !slot.is_array() {
                        *slot = Value::Array(vec![]);
                    }
                    let list = slot.as_array_mut().unwrap();
                    list.extend(numbers(&[js_trim(line).to_string()]).into_iter().map(num));
                }
            }
            return;
        }

        if b.len() >= 2 && b[1] == b'\t' && b.get(2) != Some(&b'\t') {
            // depth 2: entry start/end
            if line == "\t\t}" {
                if let Some(e) = self.entry.take() {
                    self.finish_entry(sec, e);
                }
                self.block = None;
                return;
            }
            let digits = b[2..].iter().take_while(|c| c.is_ascii_digit()).count();
            self.entry = if digits > 0 && b.get(2 + digits) == Some(&b'=') && line[3 + digits..].starts_with('{') {
                let mut e = Entry::new();
                e.insert("id".into(), Field::Text(line[2..2 + digits].to_string()));
                Some(e)
            } else {
                None
            };
            return;
        }
        let Some(entry) = self.entry.as_mut() else { return };

        if b.len() >= 3 && b[2] == b'\t' && b.get(3) != Some(&b'\t') {
            // depth 3: field or block edge
            if line == "\t\t\t}" {
                if let Some(key) = self.block.take() {
                    entry.insert(key, Field::Lines(std::mem::take(&mut self.block_lines)));
                }
                return;
            }
            let Some(eq) = line.find('=') else { return };
            let (key, val) = (&line[3..eq], &line[eq + 1..]);
            if val == "{" {
                self.block = BLOCKS.contains(&key).then(|| key.to_string());
                self.block_lines = vec![];
            } else if BLOCKS.contains(&key) && val.starts_with('{') {
                // A block written on one line, e.g. provinces={ } for a state that has lost all its provinces.
                let inner = val.strip_prefix('{').unwrap();
                let inner = js_trim(inner.strip_suffix('}').unwrap_or(inner));
                entry.insert(key.into(), Field::Lines(if inner.is_empty() { vec![] } else { vec![inner.to_string()] }));
            } else {
                let v = val.strip_prefix('"').unwrap_or(val);
                entry.insert(key.into(), Field::Text(v.strip_suffix('"').unwrap_or(v).to_string()));
            }
            return;
        }
        if self.block.is_some() {
            // deeper: inside a block we keep
            self.block_lines.push(js_trim(line).to_string());
        }
    }

    fn finish_entry(&mut self, sec: Section, e: Entry) {
        let o = &mut self.out;
        let text = |k: &str| match e.get(k) {
            Some(Field::Text(s)) => Some(s.as_str()),
            _ => None,
        };
        let lines = |k: &str| match e.get(k) {
            Some(Field::Lines(l)) => l.as_slice(),
            _ => &[],
        };
        let truthy = |k: &str| text(k).is_some_and(|s| !s.is_empty());
        let id = text("id").unwrap_or("undefined").to_string();
        match sec {
            Section::PlayerManager => {
                if o.player_country.is_none() {
                    o.player_country = text("country").map(String::from);
                }
            }
            Section::CountryManager => {
                if truthy("definition") {
                    let mut c = obj(&[("tag", text("definition")), ("capital", text("capital")), ("type", text("country_type"))]);
                    c.insert("prestige".into(), last_number(lines("prestige")));
                    c.insert("gdp".into(), last_number(lines("gdp")));
                    o.countries.insert(id, Value::Object(c));
                }
            }
            Section::Technology => {
                if truthy("country") {
                    let techs: Vec<Value> = lines("acquired_technologies").join(" ")
                        .split([' ', '"']).filter(|t| !t.is_empty()).map(|t| Value::String(t.into())).collect();
                    o.techs.insert(text("country").unwrap().into(), Value::Array(techs));
                }
            }
            Section::States => {
                // provinces={ provinces={ <first id> <count - 1> ... } }: ranges of province ids.
                let provinces = numbers(lines("provinces")).iter().enumerate()
                    .fold(0.0, |n, (i, x)| if i % 2 == 1 { n + x + 1.0 } else { n });
                let mut s = obj(&[("country", text("country")), ("region", text("region"))]);
                s.insert("arable_land".into(), num(number_or_zero(text("arable_land"))));
                s.insert("provinces".into(), num(provinces));
                // trade={ goods={ <good index>={ value=<n> ... } } }: < 0 imported, > 0 exported by the state's
                // trade center; the index is the good's position in the goods list.
                s.insert("trade".into(), Value::Object(trade_flows(lines("trade"))));
                o.states.insert(id, Value::Object(s));
            }
            Section::BuildingManager => {
                if truthy("building") && truthy("state") {
                    let mut b = obj(&[("state", text("state")), ("building", text("building"))]);
                    b.insert("levels".into(), num(number_or_zero(text("levels"))));
                    if text("building") == Some("building_trade_center") {
                        b.insert("revenue".into(), num(number_or_zero(text("trade_revenue"))));
                        b.insert("profit".into(), num(number_or_zero(text("profit_after_reserves"))));
                    }
                    o.buildings.push(Value::Object(b));
                }
            }
            Section::CombatUnits => {
                if truthy("type") {
                    let mut u = obj(&[("country", text("country")), ("type", text("type"))]);
                    u.insert("manpower".into(), num(number_or_zero(text("current_manpower"))));
                    o.units.push(Value::Object(u));
                }
            }
            Section::Formations => {
                o.formations.insert(id, Value::Object(obj(&[("country", text("country")), ("type", text("type"))])));
            }
            Section::ShipTemplates => {
                for v in numbers(lines("versions")) {
                    o.ship_versions.insert(js_key(v), Value::Object(obj(&[("type", text("type")), ("country", text("country"))])));
                }
            }
            Section::Treaties => {
                if truthy("first_country") {
                    let mut t = obj(&[("first", text("first_country")), ("second", text("second_country")),
                                      ("since", text("entered_into_force_on"))]);
                    t.insert("days".into(), number_or_null(text("binding_period")));
                    o.treaties.insert(id, Value::Object(t));
                }
            }
            Section::TreatyArticles => {
                // inputs={ { goods="paper" } { quantity=10 } } -- goods transfers name a good; money transfers only a
                // quantity (£/week).
                let inputs = lines("inputs").join(" ");
                if truthy("article") {
                    let mut a = obj(&[("article", text("article")), ("treaty", text("treaty")),
                                      ("source", text("source_country")), ("target", text("target_country"))]);
                    a.insert("goods".into(), quoted_after(&inputs, "goods=\"").map_or(Value::Null, |g| Value::String(g.into())));
                    a.insert("quantity".into(), number_or_null(number_after(&inputs, "quantity=")));
                    o.articles.push(Value::Object(a));
                }
            }
            Section::Laws => {
                // One entry per law a country has ever held; active=yes marks the current one in each group,
                // activation_date when it was enacted.
                if text("active") == Some("yes") && truthy("law") {
                    let since = text("activation_date").filter(|s| !s.is_empty());
                    let law = json!({ "id": text("law"), "since": since });
                    let key = text("country").unwrap_or("undefined").to_string();
                    o.laws.entry(key).or_insert_with(|| Value::Array(vec![])).as_array_mut().unwrap().push(law);
                }
            }
            Section::Ships => {
                if truthy("version") {
                    o.ships.push(Value::Object(obj(&[("fleet", text("fleet")), ("version", text("version"))])));
                }
            }
            Section::Date | Section::Market => {}
        }
    }
}

// An object of the fields that are there (a missing one is left out, as `undefined` was in JavaScript).
fn obj(fields: &[(&str, Option<&str>)]) -> Map<String, Value> {
    fields.iter().filter_map(|(k, v)| v.map(|v| (k.to_string(), Value::String(v.into())))).collect()
}

// A number as JSON; NaN becomes null, as JSON.stringify writes it.
fn num(n: f64) -> Value {
    serde_json::Number::from_f64(n).map_or(Value::Null, Value::Number)
}

// JavaScript's String.prototype.trim: Unicode white space (but not U+0085) and the byte-order mark.
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

// JavaScript's Number(text): "" is 0, anything that isn't a plain decimal number is NaN.
fn js_number(s: &str) -> f64 {
    let t = js_trim(s);
    if t.is_empty() {
        return 0.0;
    }
    if t.bytes().any(|c| c.is_ascii_alphabetic() && c != b'e' && c != b'E') {
        return f64::NAN;
    }
    t.parse().unwrap_or(f64::NAN)
}

// `+value || 0` and `+value || null`.
fn number_or_zero(s: Option<&str>) -> f64 {
    let n = s.map_or(f64::NAN, js_number);
    if n.is_nan() || n == 0.0 { 0.0 } else { n }
}
fn number_or_null(s: Option<&str>) -> Value {
    let n = s.map_or(f64::NAN, js_number);
    if n.is_nan() || n == 0.0 { Value::Null } else { num(n) }
}

// A number as an object key, the way JavaScript writes it (5, not 5.0).
fn js_key(n: f64) -> String {
    if n.is_nan() {
        "NaN".into()
    } else if n.fract() == 0.0 && n.abs() < 1e21 {
        format!("{}", n as i128)
    } else {
        format!("{n}")
    }
}

// `\t\t\t\t<n>={`: the start of a price channel.
fn price_channel(line: &str) -> Option<usize> {
    let digits = line.strip_prefix("\t\t\t\t")?.strip_suffix("={")?;
    (!digits.is_empty() && digits.bytes().all(|c| c.is_ascii_digit())).then(|| digits.parse().ok()).flatten()
}

// Every number in the lines that start with one (`-?\d`).
fn numbers(lines: &[String]) -> Vec<f64> {
    let starts_with_number = |l: &&String| {
        let l = l.strip_prefix('-').unwrap_or(l);
        l.bytes().next().is_some_and(|c| c.is_ascii_digit())
    };
    lines.iter().filter(starts_with_number).flat_map(|l| l.split_whitespace()).map(js_number).collect()
}

// Time series like prestige={ ... channels={ 0={ values={ 179 179 ... } } } }: the current value is the last number
// written.
fn last_number(lines: &[String]) -> Value {
    numbers(lines).last().map_or(Value::Null, |&n| num(n))
}

// trade={ goods={ <good index>={ value=<n> ... } } } -> { <good index>: <n> }
fn trade_flows(lines: &[String]) -> Map<String, Value> {
    let mut flows = Map::new();
    let mut good: Option<String> = None;
    for l in lines {
        if let Some(digits) = l.strip_suffix("={").filter(|d| !d.is_empty() && d.bytes().all(|c| c.is_ascii_digit())) {
            good = Some(js_key(js_number(digits)));
        } else if let (Some(rest), Some(g)) = (l.strip_prefix("value="), &good) {
            // /^value=(-?[\d.]+)/
            let sign = usize::from(rest.starts_with('-'));
            let len = rest[sign..].bytes().take_while(|c| c.is_ascii_digit() || *c == b'.').count();
            if len > 0 {
                flows.insert(g.clone(), num(js_number(&rest[..sign + len])));
            }
        }
    }
    flows
}

// The first `<prefix>"<text>"` with at least one character of text (/goods="([^"]+)"/).
fn quoted_after<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    let mut from = 0;
    while let Some(at) = s[from..].find(prefix) {
        let start = from + at + prefix.len();
        if let Some(len) = s[start..].find('"') {
            if len > 0 {
                return Some(&s[start..start + len]);
            }
        }
        from = from + at + 1;
    }
    None
}

// The first `<prefix><digits and dots>` (/quantity=([\d.]+)/).
fn number_after<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    let mut from = 0;
    while let Some(at) = s[from..].find(prefix) {
        let start = from + at + prefix.len();
        let len = s[start..].bytes().take_while(|c| c.is_ascii_digit() || *c == b'.').count();
        if len > 0 {
            return Some(&s[start..start + len]);
        }
        from = from + at + 1;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(text: &str, chunk: usize) -> Value {
        let mut r = Reader::new();
        for piece in text.as_bytes().chunks(chunk) {
            r.feed(piece);
        }
        serde_json::from_str(&r.finish()).unwrap()
    }

    const SAVE: &str = "SAV0102\ndate=1841.3.8\ncountry_manager={\n\tdatabase={\n\t\t3={\n\t\t\tdefinition=\"GBR\"\n\t\t\tcapital=10\n\t\t\tprestige={\n\t\t\t\tvalues={\n\t\t\t\t\t50 60.5\n\t\t\t\t}\n\t\t\t}\n\t\t}\n\t\t4=none\n\t}\n}\npops={\n\tdatabase={\n\t\t1={\n\t\t\tdefinition=\"XXX\"\n\t\t}\n\t}\n}\n";

    #[test]
    fn reads_a_country_and_skips_other_sections() {
        let o = read(SAVE, 1 << 20);
        assert_eq!(o["date"], "1841.3.8");
        assert_eq!(o["countries"], json!({ "3": { "tag": "GBR", "capital": "10", "prestige": 60.5, "gdp": null } }));
    }

    #[test]
    fn the_same_however_the_file_is_cut_into_chunks() {
        let whole = read(SAVE, 1 << 20);
        for size in [1, 2, 3, 7, 64] {
            assert_eq!(read(SAVE, size), whole, "chunks of {size} bytes");
        }
    }

    #[test]
    fn numbers_read_like_javascript() {
        assert_eq!(js_number(""), 0.0);
        assert_eq!(js_number(" 12.5 "), 12.5);
        assert!(js_number("-inf").is_nan());
        assert!(js_number("1.2.3").is_nan());
        assert_eq!(js_key(5.0), "5");
        assert_eq!(number_after("{ quantity=10 }", "quantity="), Some("10"));
        assert_eq!(quoted_after("goods=\"\" goods=\"paper\"", "goods=\""), Some("paper"));
    }
}
