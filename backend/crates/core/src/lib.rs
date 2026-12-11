//! Pure domain logic of profcost (no I/O besides loading/saving state files).
//!
//! Ported 1:1 from the Python collectors: `market.py` → [`market`], `auction_tracker.py` → [`auction`],
//! `tracker.py` → [`listing`]. State files keep the exact same JSON layout so the two implementations can share them.
pub mod auction;
pub mod clock;
pub mod listing;
pub mod market;
pub mod py;
pub mod state;
pub mod watch;
