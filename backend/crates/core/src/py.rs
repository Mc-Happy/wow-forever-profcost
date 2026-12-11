//! Helpers that reproduce Python semantics the collectors rely on (number types, rounding, time formatting).
use serde_json::{Number, Value};
use time::{OffsetDateTime, format_description::well_known::Rfc3339, macros::format_description};

/// Python's `round(x, n)`: correctly rounded, ties to even on the exact binary value.
/// Rust's fixed-precision formatting uses the same rule, so format + parse is exact.
pub fn round(x: f64, digits: usize) -> f64 {
    if !x.is_finite() {
        return x;
    }
    format!("{x:.digits$}").parse().unwrap_or(x)
}

fn utc(ts: f64) -> OffsetDateTime {
    // time.gmtime(t) truncates the fraction (all our timestamps are positive)
    OffsetDateTime::from_unix_timestamp(ts.trunc() as i64).unwrap_or(OffsetDateTime::UNIX_EPOCH)
}

/// `time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts))`
pub fn iso(ts: f64) -> String {
    utc(ts).format(format_description!("[year]-[month]-[day]T[hour]:[minute]:[second]Z")).unwrap_or_default()
}

/// `time.strftime("%Y-%m-%d", time.gmtime(ts))`
pub fn day(ts: f64) -> String {
    utc(ts).format(format_description!("[year]-[month]-[day]")).unwrap_or_default()
}

/// `int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp())`
pub fn iso_ts(s: &str) -> Option<i64> {
    let s = s.trim();
    if let Ok(t) = OffsetDateTime::parse(s, &Rfc3339) {
        return Some(t.unix_timestamp());
    }
    // fromisoformat also accepts a missing offset (naive -> local time in Python; our inputs always carry Z/offset)
    let with_z = format!("{s}Z");
    OffsetDateTime::parse(&with_z, &Rfc3339).ok().map(|t| t.unix_timestamp())
}

/// `datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()` (float, keeps fractions).
pub fn iso_ts_f(s: &str) -> Option<f64> {
    let s = s.trim();
    let t = OffsetDateTime::parse(s, &Rfc3339).or_else(|_| OffsetDateTime::parse(&format!("{s}Z"), &Rfc3339)).ok()?;
    Some(t.unix_timestamp_nanos() as f64 / 1e9)
}

/// JSON number from f64 (NaN/inf have no JSON form; Python would write NaN, we write null - never happens in practice).
pub fn num_f(x: f64) -> Value {
    Number::from_f64(x).map(Value::Number).unwrap_or(Value::Null)
}

/// Python `a + b` on JSON numbers: int + int stays int, anything with a float becomes float.
pub fn add(a: &Value, b: &Value) -> Value {
    match (a.as_i64(), b.as_i64(), a.is_f64() || b.is_f64()) {
        (Some(x), Some(y), false) => x.checked_add(y).map(Value::from).unwrap_or_else(|| num_f(x as f64 + y as f64)),
        _ => num_f(a.as_f64().unwrap_or(0.0) + b.as_f64().unwrap_or(0.0)),
    }
}

/// Counter value: an int or a float, like Python's mixed `0` / `qty * gap` accumulators.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Num {
    I(i64),
    F(f64),
}

impl Num {
    pub fn f(self) -> f64 {
        match self {
            Num::I(i) => i as f64,
            Num::F(f) => f,
        }
    }
    pub fn is_zero(self) -> bool {
        self.f() == 0.0
    }
    pub fn to_value(self) -> Value {
        match self {
            Num::I(i) => Value::from(i),
            Num::F(f) => num_f(f),
        }
    }
    pub fn from_value(v: &Value) -> Num {
        match v.as_i64() {
            Some(i) if !v.is_f64() => Num::I(i),
            _ => Num::F(v.as_f64().unwrap_or(0.0)),
        }
    }
}

impl Default for Num {
    fn default() -> Self {
        Num::I(0)
    }
}

impl std::ops::Add for Num {
    type Output = Num;
    fn add(self, o: Num) -> Num {
        match (self, o) {
            (Num::I(a), Num::I(b)) => a.checked_add(b).map(Num::I).unwrap_or(Num::F(a as f64 + b as f64)),
            (a, b) => Num::F(a.f() + b.f()),
        }
    }
}

impl std::ops::AddAssign for Num {
    fn add_assign(&mut self, o: Num) {
        *self = *self + o;
    }
}

impl std::ops::Sub for Num {
    type Output = Num;
    fn sub(self, o: Num) -> Num {
        match (self, o) {
            (Num::I(a), Num::I(b)) => a.checked_sub(b).map(Num::I).unwrap_or(Num::F(a as f64 - b as f64)),
            (a, b) => Num::F(a.f() - b.f()),
        }
    }
}

impl serde::Serialize for Num {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match *self {
            Num::I(i) => s.serialize_i64(i),
            Num::F(f) => s.serialize_f64(f),
        }
    }
}

impl<'de> serde::Deserialize<'de> for Num {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Num, D::Error> {
        let v = Value::deserialize(d)?;
        if !v.is_number() {
            return Err(serde::de::Error::custom("expected a number"));
        }
        Ok(Num::from_value(&v))
    }
}

/// CPython's built-in `sum()` (3.12+) over ints/floats, starting from int 0: the int prefix is summed exactly; the
/// first float is added plainly, then floats use Neumaier compensated summation and ints are added to the high part
/// (see `builtin_sum_impl` / `cs_add` in CPython's bltinmodule.c).
pub fn sum<I: IntoIterator<Item = Num>>(items: I) -> Num {
    let mut it = items.into_iter();
    let mut i_result: i64 = 0;
    let (mut hi, mut lo);
    loop {
        match it.next() {
            None => return Num::I(i_result),
            Some(Num::I(v)) => match i_result.checked_add(v) {
                Some(r) => i_result = r,
                None => {
                    hi = i_result as f64 + v as f64;
                    lo = 0.0;
                    break;
                }
            },
            Some(Num::F(x)) => {
                hi = i_result as f64 + x;
                lo = 0.0;
                break;
            }
        }
    }
    for item in it {
        match item {
            Num::F(x) => {
                let t = hi + x;
                if hi.abs() >= x.abs() {
                    lo += (hi - t) + x
                } else {
                    lo += (x - t) + hi
                }
                hi = t;
            }
            Num::I(v) => hi += v as f64,
        }
    }
    Num::F(if lo != 0.0 && lo.is_finite() { hi + lo } else { hi })
}

/// Python's `x // y` for floats (floor division).
pub fn floordiv(x: f64, y: f64) -> f64 {
    (x / y).floor()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_matches_python() {
        // values printed by CPython 3.14: round(0.125,2) etc.
        let cases = [
            (0.125, 2, 0.12),
            (0.375, 2, 0.38),
            (2.675, 2, 2.67),
            (1.005, 2, 1.0),
            (0.5, 0, 0.0),
            (1.5, 0, 2.0),
            (2.5, 0, 2.0),
            (-0.125, 2, -0.12),
            (12.345, 1, 12.3),
            (100.05, 1, 100.0),
        ];
        for (x, n, want) in cases {
            assert_eq!(round(x, n), want, "round({x}, {n})");
        }
    }

    #[test]
    fn time_formats() {
        assert_eq!(iso(1795858315.9), "2026-11-28T09:31:55Z");
        assert_eq!(day(1795858315.0), "2026-11-28");
        assert_eq!(iso_ts("2026-11-28T09:31:55Z"), Some(1795858315));
        assert_eq!(iso_ts("2026-11-28T10:31:55+01:00"), Some(1795858315));
    }

    #[test]
    fn sum_matches_cpython() {
        // CPython 3.14: sum([0.1]*10) == 1.0 (compensated), naive addition gives 0.9999999999999999
        assert_eq!(sum(std::iter::repeat_n(Num::F(0.1), 10)), Num::F(1.0));
        assert_eq!(sum([Num::I(1), Num::I(2)]), Num::I(3));
        assert_eq!(sum([Num::I(1), Num::F(0.5), Num::I(2)]), Num::F(3.5));
        assert_eq!(sum(std::iter::empty()), Num::I(0));
    }

    #[test]
    fn num_keeps_python_types() {
        assert_eq!(Num::I(2) + Num::I(3), Num::I(5));
        assert_eq!(Num::I(2) + Num::F(0.5), Num::F(2.5));
        assert_eq!(serde_json::to_string(&Num::F(1.0)).unwrap(), "1.0");
        assert_eq!(serde_json::to_string(&Num::I(1)).unwrap(), "1");
        assert_eq!(add(&Value::from(1), &Value::from(2)), Value::from(3));
        assert!(add(&Value::from(1), &num_f(2.0)).is_f64());
    }
}
