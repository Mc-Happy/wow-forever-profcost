# Party quests page rework

## Why
The first Quests page was one ~8,500 px scroll: per-member pick-up columns repeating the same quest givers, 76
identical accordion rows with member chips whose states were hard to tell apart, and "req" pills on every row.

## Design (approved)
- **Three panels** (sub-tabs): **Plan** (summary cards, "where to go" zone cards, catch-up list grouped per quest),
  **Pick-ups** (one card per quest giver with the avatars of who should pick each quest up, ordered by zone), and
  **Quest log** (zones / level-bands rail · member grid with one state glyph per cell · sticky detail panel).
- **Icons**: objective items, quest items (start / given / carried) via Wowhead's icon cache (`services/whIcon.ts`);
  kill / use / talk / reputation as fixed game icons; one icon per quest row.
- **Data**: QuestieDB extract adds `goals` (field 10), `srcItem` (11), `reqItems` (21), `rep` (26); faction names from
  Blizzard's static reputation-faction index. Negative `zoneOrSort` values are named as quest categories.
- Required level shows in lists only while it blocks the perspective level; the panel always shows both levels.

## Approaches considered
- Sub-tabs + grid + side panel (picked): shortest page, scannable, details without losing your place.
- Action-lane board: good for "what next", but quests appear in several lanes and the details have nowhere to go.
- Keep one scroll, tightened: least work, still long.
