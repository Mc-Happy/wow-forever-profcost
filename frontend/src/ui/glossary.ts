// Glossary: short texts for tooltips, long texts for the help drawer (written for players new to AH analysis).
export interface GlossaryEntry {
  term: string
  short: string
  long: string
}

export const GLOSSARY: Record<string, GlossaryEntry> = {
  net: {
    term: 'Net cost',
    short:
      'What leveling really costs you: everything you spend minus what you get back by selling the leftovers. Negative = you end up with a profit.',
    long: 'Net = spend − income. Spend is materials (AH + vendor), recipes and training. Income is what selling leftover crafted items is expected to bring in. A negative net means the leftovers should sell for more than everything cost – but only if they actually sell.',
  },
  spend: {
    term: 'Spend',
    short: 'Gold you need up front: materials, recipes and training – before selling anything.',
    long: 'The money that leaves your bags while leveling. Plan to have at least this much, even if the net cost is low or negative.',
  },
  income: {
    term: 'Income',
    short: "Expected gold from selling the items you crafted along the way and don't need any more.",
    long: 'Leftover crafted items are sold on the AH (after the AH cut) or to a vendor, depending on the Sell leftovers setting and on how likely they are to sell.',
  },
  typicalSafe: {
    term: 'Typical vs Safe',
    short:
      'Typical = the expected number of crafts. Safe = what you need with bad luck on skill-ups (about 1 in 20 players needs more).',
    long: "Yellow and green recipes only sometimes give a skill point, so the number of crafts varies. Typical is the average; Safe is the 95th percentile – buy for Safe if you want to be sure you won't run short mid-leveling.",
  },
  skillColors: {
    term: 'Skill-up colors',
    short:
      'Orange always gives a point, yellow usually, green rarely, grey never. Chance falls linearly from yellow to grey.',
    long: "The page uses Wowhead's color thresholds per recipe: orange → yellow → green → grey. Between yellow and grey the chance of a skill-up is (grey − skill) / (grey − yellow).",
  },
  orderBook: {
    term: 'Order book',
    short:
      'All auctions for an item, sorted by price. Buying 50 units means taking the cheapest auctions first, then more expensive ones.',
    long: 'The estimate "walks the book": it buys the cheapest listings first and moves up in price until it has enough. That is why buying a lot costs more per unit than the lowest price you see.',
  },
  lowestListing: {
    term: 'Lowest listing',
    short: 'The cheapest auction currently up for an item – the price you see first in the AH.',
    long: 'Price history from Undermine only records the lowest listing per hour, not how many units are available at that price.',
  },
  median: {
    term: 'Median',
    short:
      'The middle value: half of the time the price was lower, half of the time higher. Less affected by a single odd auction than an average.',
    long: 'Used as the "normal" price of an item or of your shopping list over the collected period.',
  },
  thin: {
    term: 'Thin supply',
    short:
      'Not enough units listed to buy what you need right now – the rest is priced at the recent median and may take time to find.',
    long: 'If an item is thin, buy in several sessions or check the Sell-through tab for a better moment.',
  },
  ahCut: {
    term: 'AH cut',
    short:
      'The auction house keeps a share of every sale: 5% at the Alliance and Horde houses, 15% at the neutral Blackwater house. Prices shown for selling are already after the cut of the house you picked.',
    long: 'The cut per house comes from the server config (houses → cut). AH deposits (paid when listing, refunded only if the item sells) are not included in the estimate.',
  },
  deposit: {
    term: 'Deposit',
    short: 'Fee paid when you list an auction; you get it back only if the item sells. Not included in the estimate.',
    long: "Deposits depend on the item's vendor price and the auction duration. For cheap leveling items they are usually small. The neutral Blackwater house charges noticeably higher deposits than the faction houses.",
  },
  auctionHouse: {
    term: 'Auction house',
    short:
      "Which auction house every tab reads: your faction's house or the neutral Blackwater house (Booty Bay, Gadgetzan, Everlook) that both factions share. Prices, order books, sales numbers and the AH cut all follow this choice.",
    long: "Each house is its own market: Blackwater usually has fewer listings and fewer buyers, and takes a 15% cut instead of 5%. Only houses your faction can use are offered. Switching reloads the open tabs' data for that house; data already loaded for a house is kept, so switching back is instant.",
  },
  betterAt: {
    term: 'Better at',
    short:
      "Another auction house your faction can use where this item nets clearly more per unit (after THAT house's cut) and still sells. The amount is the extra per unit compared with the picked house.",
    long: 'Only houses with sales data count. Blackwater takes 15% instead of 5%, so an item has to be noticeably dearer there to net more; it also usually has fewer buyers – check "You sell / day" in the detail panel.',
  },
  crossHouse: {
    term: 'Cross-house',
    short:
      'Buy at one house, sell at the other: listings cheaper than what the item nets at the other house after its cut, times what that house absorbs per day.',
    long: "Uses the lowest listings (load the order books for exact quantities) and the selling house's sales numbers. Travel time and deposits are not included; rows marked estimated have less than 12 h of observed sales at the selling house.",
  },
  ahBest: {
    term: 'Buy at all my houses',
    short:
      'Materials and recipes are bought wherever they are cheapest among the houses your faction can use; shopping lists say which house to buy each line at.',
    long: 'The order books of your faction house and the neutral house are merged, cheapest listings first. Selling (leftovers, post prices, sell-through) still uses the house picked in the menu – the Sell-through tab and the item drawer show where an item sells better.',
  },
  sellWindow: {
    term: 'Sell window',
    short:
      'How long you are willing to wait for leftovers to sell before vendoring them (used by "AH first, unsold to vendor").',
    long: 'Longer windows mean more of your leftovers count as sold on the AH.',
  },
  sellThrough: {
    term: 'Sell-through (sells in X h)',
    short:
      'The share of your units expected to sell within the window if you list at the lowest price. 100% = everything sells.',
    long: "Realistic, not best case: buyers per day on this realm × YOUR share of them (you compete with what is listed near the cheapest price), you post at most 5 of an item per day, and it is capped by the item's sale rate (most listings on the AH never sell). Posting far more than your share of buyers also lowers the price you can get. A low value means the leftovers will probably end up at the vendor.",
  },
  saleRate: {
    term: 'Sale rate',
    short:
      'Share of listings that actually sell. The rest expire or get cancelled. Measured by the listing tracker; 15% is assumed until an item has been tracked for 12 hours.',
    long: 'Across ~900 tracked items only about 3 in 10 units that leave the AH were bought – undercuts, expiries and no buyers take the rest. An item with a 20% sale rate means a listing sells about one time in five per posting period; leaving it up for 48 h gives it two chances.',
  },
  marketShare: {
    term: 'Your share of buyers',
    short:
      'Buyers take the cheapest offers, and you are not alone there: you share them with the units listed within 5% of the cheapest price.',
    long: 'Share = what you post (at most 5 of an item at a time) ÷ (what you post + competing units near the cheapest price, from the live order book or a quarter of the usual listed amount). 10 sales a day with 15 competing units and 5 of yours ≈ 2.5 for you.',
  },
  soldPerDay: {
    term: 'Sold per day',
    short: 'How many units of an item buyers take per day on this realm.',
    long: 'Comes from the listing tracker (no "?") or, until enough tracking exists, from a statistical estimate based on hourly totals (shown with "?"; it can overstate demand).',
  },
  exactTracking: {
    term: 'Exact tracking (Blizzard feed)',
    short:
      'Blizzard publishes every auction on the AH each hour with its own id and time left. Following the ids tells sales from expiries far better than price levels can.',
    long: 'An auction that disappears while it still had 2 h or more left cannot have expired – it was bought (or cancelled). One with less than 2 h left may have expired: those are split at the rate measured on the clear cases. A vanished auction that had been undercut, replaced by a same-size posting up to 10% cheaper, is a cancel + relist and is ignored. Limits: hourly snapshots, no seller names.',
  },
  tracked: {
    term: 'Tracked vs estimate (?)',
    short:
      'Tracked = measured by following individual auctions hourly. "?" = estimated from hourly totals, less reliable and often too high.',
    long: 'While proxy.py runs, the listing tracker follows every price level of an item. Units bought from the cheapest listings count as sold; units vanishing while cheaper ones stay up count as expired. After 12 h of tracking these numbers replace the estimate.',
  },
  expired: {
    term: 'Expired / reposted / undercut',
    short:
      'Expired = auction ended unsold. Undercut = someone lists cheaper than you. Reposted = a seller cancels and lists again cheaper.',
    long: 'Most auctions on any AH expire unsold. The tracker separates real sales from expirations and reposts so sell-through numbers are not inflated.',
  },
  incomeCertainty: {
    term: 'Income certainty',
    short:
      'How much of the "everything sells" income you can actually expect. 100% = all leftovers expected to sell (or go to the vendor anyway).',
    long: 'Expected income ÷ income if every leftover sold at the AH price. In "AH only" mode it is the share expected within the sell window.',
  },
  percentile: {
    term: 'Percentile (P10 / P90)',
    short:
      'P10 = the price was at or below this 10% of the time (cheap moments). P90 = above it only 10% of the time (expensive moments).',
    long: 'Percentiles describe how prices moved over the collected period. "Now at the 85th percentile" means the current price was lower 85% of the time – i.e. it is expensive right now.',
  },
  volatility: {
    term: 'Volatility',
    short: 'How much the price jumps around (standard deviation ÷ average). 5% = very stable, 40%+ = swings a lot.',
    long: 'High-volatility materials are where timing matters most: buying at a good moment can save a lot, buying at a spike costs a lot.',
  },
  priceRisk: {
    term: 'Price risk ±',
    short:
      'Half the distance between the cheap (P10) and expensive (P90) moments of your shopping list over the last 3 days – how much the cost currently swings.',
    long: 'A ±15% price risk on 20g means the same list cost between about 17g and 23g over the last 3 days. Older history is left out so it reflects the current market.',
  },
  verdict: {
    term: 'Good time / normal / wait',
    short:
      'Compares buying now with the collected history: good = cheaper than 75% of the time, wait = more expensive than 75% of the time.',
    long: "Based on the percentile of the shopping list's current cost. It describes the past, not a forecast – prices can keep rising.",
  },
  bestTime: {
    term: 'Best time of day',
    short: 'Hours (your local time) when the list was typically cheapest – shown only if that held on most days.',
    long: 'Often late evening or night, when fewer buyers are online and sellers have relisted.',
  },
  trend: {
    term: 'Trend',
    short: 'Median price of the last 3 days compared with the whole period. +10% = prices have been rising lately.',
    long: '',
  },
  anomaly: {
    term: 'Unusual price (outlier)',
    short:
      'The current lowest listing is far from what the item usually sells for (≥ 2.5× or ≤ 0.4× its 14-day median), or the book suddenly emptied. One odd listing is not a market price.',
    long: 'Typical case: someone buys out all the cheap listings and a lone overpriced one (say 10g for boots that sell for 2s) becomes the "lowest price". The calculator never counts a sale above the item\'s usual 75th-percentile price, does not buy from listings above 2× that price (the missing units are priced at the usual median, with a "wait, farm or craft" warning), and marks the item with ⚠ unusual price. Unusually cheap listings are still bought – they are real – but may vanish quickly.',
  },
  spike: {
    term: 'Spike / bargain',
    short: 'Spike = current price above its P90 (unusually expensive). Bargain = below its P10 (unusually cheap).',
    long: 'Spikes often come from someone buying out the cheap listings; they usually settle within hours or days.',
  },
  intermediate: {
    term: 'Intermediate',
    short: 'Something you craft only to use in a later recipe (e.g. bolts of cloth, blasting powder).',
    long: 'The estimate decides per item whether crafting or buying it is cheaper.',
  },
  leftover: {
    term: 'Leftover',
    short: "Crafted items you don't need for later steps – sold to the AH or a vendor.",
    long: '',
  },
  profitPerDay: {
    term: 'Profit per day',
    short:
      'What an item earns you per day if you keep it posted: margin per unit (AH price after the AH cut, minus materials for crafted items) × units you can sell per day.',
    long: 'Materials you gather count at their full sale price (no cost). Price pressure from posting more than your share of buyers is included, and cooldowns cap how many crafted units you make a day. It assumes you relist as things sell.',
  },
  youPerDay: {
    term: 'You sell per day',
    short:
      "Units YOU can expect to sell per day at the cheapest price: buyers on this realm × your share of them, capped by the item's sale rate and posting at most 5 at a time.",
    long: 'Lower than the market total on purpose: you compete with what is listed near the cheapest price, and most listings on the AH never sell.',
  },
  provenSeller: {
    term: 'Proven seller',
    short:
      'A recipe in your range whose product sells at least once a day and is worth more on the AH than its materials.',
    long: 'Good candidates for crafting a few extra while leveling, to earn some gold back.',
  },
  legacyPoint: {
    term: 'Legacy point',
    short:
      'WoW Forever gives 1 permanent point per crafting profession at skill 150, 225 and 300 – kept even after unlearning.',
    long: 'The planner ranks professions by gold per point. Each profession is leveled in one go because learning another one in the Alchemy slot wipes it; Herbalism is kept.',
  },
  relevel: {
    term: 'Re-level',
    short: 'Learning Alchemy again from 1 after using its slot for another profession.',
    long: 'Added once in the legacy planner from the first row that needs the slot.',
  },
  apiPoints: {
    term: 'API points',
    short:
      'Undermine Exchange allows 3,000 data requests ("points") per hour for this key. The background jobs pause at the safety reserve.',
    long: "A full AH snapshot costs 3, one item's order book 1, its 14-day history 3. proxy.py caches everything, so recalculating is usually free.",
  },
  snapshot: {
    term: 'AH snapshot',
    short: 'Undermine scans the auction house about once an hour; all prices are from the latest scan.',
    long: '',
  },
  netPerPoint: {
    term: 'Cost per point',
    short: 'Net cost (plus your time value) divided by the legacy points the row earns.',
    long: '',
  },
  craftTime: {
    term: 'Crafting time',
    short:
      "Number of crafts × the recipe's cast time (from Wowhead's WoW Forever data). Only time spent casting – travel, buying and selling are not included.",
    long: 'Crafting in a row with "Create all" still casts each item one by one, so 200 crafts of a 5 s recipe take about 17 minutes. "~" means some cast times were unknown and a typical value for the profession was assumed.',
  },
  overtime: {
    term: 'Working Overtime (legacy perk)',
    short:
      'Legacy Professions perk, 0–5 points: +4 percentage points of skill-up chance per point (5/5 = +20) on yellow and green recipes. Orange is always 100%, grey always 0%.',
    long: "Enter how many legacy points you put into Working Overtime. A yellow recipe at 50% becomes 70% with 5 points, so every plan needs fewer crafts – most noticeable late in a recipe's range (green), where each craft is otherwise a coin flip.",
  },
  merchantFavor: {
    term: "Merchant's Favor",
    short:
      'WoW Forever currency from the trade factions (Azeroth Commerce Authority / Durotar Supply and Logistics). Fill an empty Waylaid Crate with one of the bundles printed on it and turn it in: 5–40 favor plus a little silver, depending on tier and crate color.',
    long: 'Favor buys the new profession recipes, the Pack Kodo (6,000), the Minimule and more. It is per character (cannot be mailed). Apprentice crates give 5 (white) / 10 (green), Journeyman 10 / 20, Expert 15 / 30 and Artisan 20 / 40 – the Expert and Artisan values are reported by players, so they are editable. Your first ever turn-in gives a one-time +50.',
  },
  perfBonus: {
    term: 'Performance Bonus (legacy perk)',
    short:
      "Legacy Professions perk, 0–3 ranks: each rank is a 5% chance to get double Merchant's Favor from a crate turn-in (3/3 = 15%).",
    long: 'The planner counts the average: expected favor = base × (1 + 0.05 × ranks), so 3/3 makes every crate worth 15% more favor on average and cuts the cost per favor by about 13%. Silver back is counted on the base favor only.',
  },
  favorPlanner: {
    term: 'Merchant favor planner',
    short:
      'Ranks every Waylaid Crate by cost per favor (crate + cheapest fill − silver back, ÷ expected favor) at the live AH prices, then builds the cheapest plan for a favor target with a shopping list and Auctionator export.',
    long: 'The plan is greedy: it repeatedly "buys" the next crate with the lowest cost per favor, walking each order book from the cheapest auction up, so once the cheap listings of a crate or a fill run out the next-best crate takes over. Only what is listed right now counts, at its real price – if the listings run out before the target, the plan says how much is missing. Crates above your character level are left out unless included.',
  },
  enchantPlanner: {
    term: 'Enchant planner',
    short:
      "Loads a character from the Blizzard armory by name and surname (gear, current enchants, talents, stats), then ranks every enchant that fits each item – Enchanting recipes plus armor kits, scopes, stones and oils – by your build's stat weights, against the enchant already on it, with the AH cost.",
    long: 'Value = Σ weight × stat; the weights start from a preset for your class and the talent tree with the most points, and are editable. Gain = value − current enchant. Cost: for an enchant, the reagents you bring the enchanter (walking the live order books) plus an optional tip; for an item, the cheaper of buying it on the AH or its crafting materials. Each enchant shows the skill, runed rod and recipe source the enchanter needs, and a 14-day price line per reagent. Procs (Crusader, Fiery…) have no fixed stats: give them your own value. Set the Enchanter skill to the Enchanting level of the enchanter you use: enchants needing more are left out (kits, scopes and stones are not affected – they can be bought). "Include recipes" adds the formulas, patterns, schematics and plans the plan needs to the shopping list.',
  },
  totalGain: {
    term: 'Total gain',
    short:
      'How much stronger the planned enchants make you, in points of your stat weights: the sum of every picked enchant’s gain over the enchant already on that item.',
    long: 'Gain of one enchant = its value (Σ weight × stat) − the value of the current enchant on the item, so replacing +3 Agility with +7 Agility counts only the extra +4. One point = one unit of your build’s reference stat (shown under Stat weights, e.g. 1 point = 1 ranged attack power). Unticked slots are not counted. It is a comparison score for your build, not a stat on your character sheet: derived stats (attack power from Agility, crit…) are not added on top.',
  },
  alchemyPlanner: {
    term: 'Alchemy planner',
    short:
      'Lists the Alchemy potions and elixirs (plus the healing potions First Aid makes) you can use at your character level (sorted by required level), with icon, effect, the Alchemy skill needed, where the recipe comes from, craft cost and the AH price. Tick some, set how many, and get the shopping list.',
    long: 'The shopping list walks the live order books (1 API point per ingredient, cached 30 min), adds vendor items at vendor price and optionally the recipe learn cost. Below it: the cost of the AH part over the collected price history, whether now is a good time to buy, the cheapest time of day and a bargain / spike alert for each ingredient. Item levels, icons and effects come from Wowhead (cached 7 days).',
  },
  alchemyChecklist: {
    term: 'Checklist',
    short:
      'Tick what you have bought or crafted to see what is left. Ticking a purchase locks its price at the current AH price (editable – type what you paid); "have it" marks things already in your bags, which then cost nothing and drop out of the shopping list.',
    long: 'Spent = ticked lines at their locked prices; left to get = the rest at today\'s order-book prices. If you raise a quantity after ticking, the line shows how many are still left. "Copy what\'s left for Auctionator" exports only the remaining AH purchases. The checklist is saved in this browser until you press Reset checklist.',
  },
  alchemyPreset: {
    term: 'Alchemy presets',
    short:
      'Named sets of the Alchemy planner: the ticked potions with their quantities plus the filters (Potions / Elixirs, skill filter, learn cost). Saved in this browser, so they survive restarts.',
    long: "Pick a preset to load it (it loads the potion list first if needed). Type a name and press Save preset to store the current state – saving under the selected preset's name (or leaving the name empty) updates it. Character level and faction stay with the main inputs.",
  },
  transmute: {
    term: 'Transmutes',
    short:
      'Every Alchemy transmute with what one cast costs, what the result sells for (AH after the AH cut, capped at its usual 14-day P75; vendor price as the floor) and the profit. Type a number of casts to see the batch: inputs walked through the order book, the result priced for flooding, and how many are likely to sell in the sell window.',
    long: 'Profit per day = profit per cast × the casts the cooldown allows in 24 h (cooldowns from the Wowhead Forever data). The "known" tick is yours to set, because the Battle.net profile does not list learned recipes. Planned casts build a merged shopping list (one order-book walk per item) with an Auctionator export.',
  },
  transmuteInput: {
    term: 'Input cost: buy vs own mats',
    short:
      'Buy: reagents priced at what they cost on the AH now (order book walked for the batch). Own mats: reagents you already have, priced at what you would get selling them instead (AH after the cut, or vendor). That is the real cost of transmuting them.',
    long: 'With Buy, the cost per cast uses the cheapest listings; a batch walks further up the order book (never into an overpriced tail, which is priced at the usual median instead). The shopping list always shows what buying would cost.',
  },
  transmuteSmelt: {
    term: 'Smelting (miner)',
    short:
      'On: Iron, Mithril and Thorium Bars are priced at the cheaper of buying the bar or buying the ore and smelting it (1 ore = 1 bar). The shopping list then buys ore where that is cheaper. Only in "Buy on the AH" mode.',
    long: 'Heavy Thorium Bar (Legionite) is not included because its smelting recipe is not confirmed. Arcane Crystal and Fel Crystal cannot be crafted. Smelting needs Mining 125 (Iron), 175 (Mithril) or 230 (Thorium).',
  },
  watch: {
    term: 'Watchlist',
    short:
      'Items you follow, with their price in the latest AH snapshot, the change since you added them and over 24 h, and the usual (14-day median) price. Alerts: a target price, a drop from the recent high, a price well under usual, a restock – as system notifications from an open tab or by Web Push from your own backend.',
    long: "The page reads the hourly realm summary, which lists every item on the AH (gear included), so following an item costs nothing. On each new snapshot every item's rule is checked: target (price at or below it), drop (fell N % from its high since the last alert), under usual (N % below the 14-day median), rises (optional), restock (back after selling out) and any change. A level condition (target, under usual) fires when it becomes true, and again only when the price falls a further step (the drop %). The cooldown stops repeats unless the price drops that further step. Quiet hours hold alerts and send one summary afterwards. Web Push needs `profcost serve` running: it checks the same rules on the server and reaches the browser even when the page is closed.",
  },
  transmuteDetails: {
    term: 'Transmute details',
    short:
      'Open a transmute with ▸: its profit per cast over the last 14 days (is today normal?), the most profitable batch size, the hours its inputs are cheapest and its result priciest, and a suggested post price.',
    long: 'Best batch: the batch profit for growing cast counts (inputs walked up the order book, the result priced lower as you flood the market). It stops where profit peaks or the inputs run out. Post price: 1c under the cheapest listing, or the usual median when that listing is unusually low (below the usual P25), never below what a vendor pays. Timing: the 3-hour window that was cheapest (or priciest) on most of the last 7 days, in your local time.',
  },
  transmuteRing: {
    term: 'Elemental ring',
    short:
      'The essence transmutes (Air → Fire → Earth → Water → Air, Undeath ↔ Water, Life ↔ Earth) ranked by profit per cast, plus the best thing to turn each essence into, using the input-cost mode you chose.',
    long: 'Only conversions with a price on both sides are listed. "Keep / sell it" means no conversion of that essence beats selling it as it is.',
  },
  travel: {
    term: 'Allow vendor-recipe trips',
    short:
      'Off (default): the Cheapest plan and Proven sellers only use recipes from the trainer or the AH – no travelling to recipe vendors. On: recipes sold by vendors (other zones, limited stock) are allowed too.',
    long: 'Off, a recipe whose recipe item is on the AH is bought there even if a vendor sells it cheaper, and vendor-only recipes are skipped. Guide plans (official / community) are not changed – their vendor recipes are still listed under "Vendor recipe trips".',
  },
  timeValue: {
    term: 'My time (gold / hour)',
    short:
      'How much an hour of crafting is worth to you. 0 = only gold counts. Otherwise the plan and the legacy ranking add this cost per hour of crafting.',
    long: 'With a time value the Cheapest plan prefers faster recipes, and the legacy planner ranks professions by gold plus your time. Example: at 5 g/h, a plan that takes 2 h longer must save more than 10 g to win.',
  },
  goldPerHour: {
    term: 'Gold per hour of crafting',
    short:
      'Profit per craft divided by its cast time – what crafting this recipe earns per hour, if everything you make sells.',
    long: '',
  },
  plan: {
    term: 'Plan',
    short:
      "Which recipes to craft at which skill. Cheapest = built from today's prices; guides = fixed routes from Wowhead.",
    long: '',
  },
  gqScore: {
    term: 'Gear score (GearQuest)',
    short:
      "The average GearQuest index of your worn gear: each slot reads 0–100, where 100 is the best piece in the addon's list for your class, spec and level and 0 the worst. An empty slot counts 0.",
    long: "Item score = Σ stat × the spec's weight, plus weapon DPS × its weight, times an armor-type factor on armor slots (the addon's formula). Items in the addon's list use its own score, which also prices procs. Random-enchantment items use the roll the armory shows. Rings and trinkets are worn in pairs, so the second best already reads 100. A two-hander is compared with the best one-hand + off-hand pair, as one weapon set. Items the addon does not list are scored from their Wowhead tooltip (marked est.).",
  },
  gqLongTerm: {
    term: 'Long-term pick (staying power)',
    short:
      'The upgrade that stays near the top of the list for the most levels: you can wear it within 5 levels, it beats what you wear, and it stays within 10% of the best piece for several levels in a row (⏳ = how many).',
    long: "For every piece the list ranks, the tool follows it level by level from when you can wear it: a level counts while the piece is in that level's list and scores at least 90% of the best piece there, and the count stops at the first level it falls behind. The stretch may start a few levels on, when today's best drops off the list. The long-term pick is the one with the longest stretch (at least 4 levels). The strip in an expanded slot shows the next 16 levels: bright = #1, light = near the top, hollow = not wearable yet. It shows when an item is worth getting even if something slightly better exists right now.",
  },
  gqGain: {
    term: 'Gain',
    short:
      "The big number is the addon's item points the upgrade adds in that slot (no upper limit: shields and plate score high). The GS line under it is how much your 0–100 gear score would move.",
    long: "GS = the slot's index change over the number of scored slots, so it is what the score at the top of the page would read with the item worn. Rings and trinkets replace the weaker of the pair; a weapon set moves both hand rows. A long-term pick that arrives later is measured at the level you can wear it, against what you wear now.",
  },
  gqAh: {
    term: 'Upgrades on the auction house',
    short:
      'Pieces from the lists that beat what you wear and are listed on the picked auction house now, ranked by gain per gold.',
    long: 'Gain is in points of your spec (see Gear score). Price is the cheapest listing. For random-enchantment items any roll counts as the same item on the auction house, so check the suffix before you buy. Only items you can wear at the chosen level are shown.',
  },
}

/** What each plan type is, its strengths and known flaws ("About this plan"). Texts may contain <b> markup. */
export const PLAN_KIND_TEXT: Record<
  'cheapest' | 'official' | 'community',
  { what: string; good: string[]; flaws: string[] }
> = {
  cheapest: {
    what: "Built by this page: a search over every skill point that picks, for each point, the recipe with the lowest expected cost at <b>today's AH prices</b> – materials (crafting intermediates when that is cheaper), minus half of the expected income from selling what you craft (a safety margin: big purchases cost more than the lowest listing) – based on how much of that product actually sells on this realm for the quantity planned (market-wide sales data collected by proxy.py; vendor price only in Vendor-only mode) – plus the cost of learning the recipe. It prefers recipes whose products move on the AH and avoids ones that would pile up.",
    good: [
      'Adapts to the current market – avoids materials that are expensive right now',
      'Can use unusual but cheap recipes that guides skip',
    ],
    flaws: [
      'Changes when prices move – re-check right before buying',
      "Ranks recipes by the snapshot's lowest price, while the shopping list walks the real order book: in thin markets buying costs more than the plan expected",
      'Sales estimates for products are statistical (tracked numbers lean low for busy markets); you get only a share of buyers and most listings never sell (15% assumed until tracked); products without collected data count at a quarter of their AH price',
      'With "Allow vendor-recipe trips" on, may pick recipes from vendors in other zones (limited stock) – travel time is not counted; off (default) it skips vendor-only recipes and buys recipe items on the AH instead',
      'AH deposits and your time are ignored; skill-up chances come from Wowhead colors (a few learn levels are guessed)',
    ],
  },
  official: {
    what: "Wowhead's official leveling guide for WoW Forever, a fixed recipe path written by editors and followed step by step; this page prices it with today's AH prices.",
    good: [
      'Proven route – recipes are easy to get and the path is known to work',
      'Stable: the same plan regardless of price swings',
      'Often crafts items that are popular (and sellable)',
    ],
    flaws: [
      'Not price-aware – popular routes keep their materials expensive',
      'Text-only steps (e.g. "buy from vendor", "train") cannot be costed',
      'Steps can run until recipes turn green/grey; the model adds the extra crafts that costs',
    ],
  },
  community: {
    what: "A player-written guide from Wowhead's community section, priced with today's AH prices.",
    good: ['Sometimes uses cheaper or more Forever-specific routes than the official guide'],
    flaws: [
      'Quality and Forever accuracy vary – may be written for another version',
      'Can have gaps or end early (see warnings)',
      'Not price-aware, text-only steps are not costed',
    ],
  },
}
