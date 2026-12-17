// Enchant effects: what an enchant / armor kit / scope / stone / oil adds, parsed from its Wowhead tooltip text (or from
// the Blizzard `display_string` of an enchant already on the gear). Pure functions, no store access.

export const STAT_KEYS = [
  'agi',
  'str',
  'sta',
  'int',
  'spi',
  'ap',
  'rap',
  'meleeDmg',
  'rangedDmg',
  'hit',
  'crit',
  'spellCrit',
  'haste',
  'meleeHaste',
  'spellPower',
  'healing',
  'firePower',
  'frostPower',
  'shadowPower',
  'arcanePower',
  'naturePower',
  'holyPower',
  'mp5',
  'armor',
  'defense',
  'dodge',
  'block',
  'resistAll',
  'resistFire',
  'resistFrost',
  'resistNature',
  'resistShadow',
  'resistArcane',
  'speed',
  'mountSpeed',
  'gathering',
  'threat',
  'threatDown',
] as const
export type StatKey = (typeof STAT_KEYS)[number]
export type Stats = Partial<Record<StatKey, number>>

export const STAT_LABEL: Record<StatKey, string> = {
  agi: 'Agility',
  str: 'Strength',
  sta: 'Stamina',
  int: 'Intellect',
  spi: 'Spirit',
  ap: 'Attack power',
  rap: 'Ranged attack power',
  meleeDmg: 'Melee weapon damage',
  rangedDmg: 'Ranged weapon damage',
  hit: 'Hit %',
  crit: 'Crit %',
  spellCrit: 'Spell crit %',
  haste: 'Attack & cast speed %',
  meleeHaste: 'Melee speed %',
  spellPower: 'Spell damage & healing',
  healing: 'Healing (only)',
  firePower: 'Fire damage',
  frostPower: 'Frost damage',
  shadowPower: 'Shadow damage',
  arcanePower: 'Arcane damage',
  naturePower: 'Nature damage',
  holyPower: 'Holy damage',
  mp5: 'Mana per 5 s',
  armor: 'Armor',
  defense: 'Defense',
  dodge: 'Dodge %',
  block: 'Block %',
  resistAll: 'All resistances',
  resistFire: 'Fire resistance',
  resistFrost: 'Frost resistance',
  resistNature: 'Nature resistance',
  resistShadow: 'Shadow resistance',
  resistArcane: 'Arcane resistance',
  speed: 'Run speed %',
  mountSpeed: 'Mounted speed',
  gathering: 'Gathering skill',
  threat: 'Threat %',
  threatDown: 'Less threat %',
}

export interface Effect {
  /** the sentence the stats were read from */
  text: string
  stats: Stats
  /** oils and stones: 30 minutes, not a permanent enchant */
  temporary: boolean
  /** only against some targets (Beastslayer, Demonslaying …) or a proc we can't value */
  situational: boolean
  /** nothing could be read: the UI asks for a manual value */
  unparsed: boolean
  /** item: character level needed to use it */
  reqLevel: number | null
  /** item: "Only usable on items level N and above" */
  minItemLevel: number | null
  /** item level of the item itself (an equipped item's tooltip) */
  itemLevel: number | null
}

const PRIMARY: Record<string, StatKey> = {
  agility: 'agi',
  strength: 'str',
  stamina: 'sta',
  intellect: 'int',
  spirit: 'spi',
}
const SCHOOL_POWER: Record<string, StatKey> = {
  fire: 'firePower',
  frost: 'frostPower',
  shadow: 'shadowPower',
  arcane: 'arcanePower',
  nature: 'naturePower',
  holy: 'holyPower',
}
const RESIST: Record<string, StatKey> = {
  fire: 'resistFire',
  frost: 'resistFrost',
  nature: 'resistNature',
  shadow: 'resistShadow',
  arcane: 'resistArcane',
}
const STAT = '(agility|strength|stamina|intellect|spirit)'
const SCHOOL = '(fire|frost|shadow|arcane|nature|holy)'

type Rule = [RegExp, (m: RegExpMatchArray, add: (k: StatKey, v: number) => void, ctx: { ranged: boolean }) => void]
const n = (s: string | undefined) => Number(s)

/** Ordered: the specific phrasings first; every match is blanked out so later rules can't count it twice. */
const RULES: Rule[] = [
  [
    /(?:\+?(\d+) (?:to )?all stats|all stats \+(\d+))/g,
    (m, add) => {
      for (const k of ['agi', 'str', 'sta', 'int', 'spi'] as StatKey[]) add(k, n(m[1] ?? m[2]))
    },
  ],
  [/resistance to all schools of magic by (\d+)/g, (m, add) => add('resistAll', n(m[1]))],
  [/(\d+) to all resistances/g, (m, add) => add('resistAll', n(m[1]))],
  [/all resistances? \+(\d+)/g, (m, add) => add('resistAll', n(m[1]))],
  [new RegExp(`resistance to ${SCHOOL} by (\\d+)`, 'g'), (m, add) => add(RESIST[m[1]], n(m[2]))],
  [new RegExp(`\\+?(\\d+) ${SCHOOL} resistance`, 'g'), (m, add) => add(RESIST[m[2]], n(m[1]))],
  [new RegExp(`${SCHOOL} resistance \\+(\\d+)`, 'g'), (m, add) => add(RESIST[m[1]], n(m[2]))],
  // healing + damage pairs: spell power = the damage part (it heals too), healing = the extra healing
  [
    /healing(?: spells| done)?(?: by)? up to (\d+)(?: points)?(?: of healing)?(?: to healing spells)? and (?:the effects of your )?(?:spell )?damage(?: spells)?(?: by)? up to (\d+)/g,
    (m, add) => {
      add('spellPower', n(m[2]))
      add('healing', n(m[1]) - n(m[2]))
    },
  ],
  [
    /up to (\d+) points of healing to healing spells and up to (\d+) points of damage to damage spells/g,
    (m, add) => {
      add('spellPower', n(m[2]))
      add('healing', n(m[1]) - n(m[2]))
    },
  ],
  [
    /healing (?:by up to|\+)(\d+) and (?:spell )?damage (?:by up to|\+)(\d+)/g,
    (m, add) => {
      add('spellPower', n(m[2]))
      add('healing', n(m[1]) - n(m[2]))
    },
  ],
  [
    /healing spells by up to (\d+) and (?:the effects of your )?damage spells by up to (\d+)/g,
    (m, add) => {
      add('spellPower', n(m[2]))
      add('healing', n(m[1]) - n(m[2]))
    },
  ],
  [/(?:spell )?damage and healing(?: done)?(?: by)? up to (\d+)/g, (m, add) => add('spellPower', n(m[1]))],
  [/(?:add|grant) (\d+) spell power/g, (m, add) => add('spellPower', n(m[1]))],
  [/(?:add )?(\d+) to spell power/g, (m, add) => add('spellPower', n(m[1]))],
  [/spell power \+(\d+)/g, (m, add) => add('spellPower', n(m[1]))],
  [/up to (\d+) damage to spells/g, (m, add) => add('spellPower', n(m[1]))],
  [new RegExp(`${SCHOOL} damage by up to (\\d+)`, 'g'), (m, add) => add(SCHOOL_POWER[m[1]], n(m[2]))],
  [
    new RegExp(`up to (\\d+) additional ${SCHOOL} damage when casting`, 'g'),
    (m, add) => add(SCHOOL_POWER[m[2]], n(m[1])),
  ],
  [/healing(?: done| spells)? by up to (\d+)/g, (m, add) => add('healing', n(m[1]))],
  [/spell power value by (\d+)/g, (m, add) => add('spellPower', n(m[1]))],
  // weapon add-ons
  [/scope to a [^.]*? damage by (\d+)/g, (m, add) => add('rangedDmg', n(m[1]))],
  [/scope to a [^.]*? chance to hit by (\d+)%/g, (m, add) => add('hit', n(m[1]))],
  [/scope to a [^.]*? critical strike chance by (\d+)%/g, (m, add) => add('crit', n(m[1]))],
  [/scope \(\+(\d+) damage\)/g, (m, add) => add('rangedDmg', n(m[1]))],
  [/(?:sharp weapon damage|damage of a blunt weapon) by (\d+)/g, (m, add) => add('meleeDmg', n(m[1]))],
  [/critical chance on a melee weapon by (\d+)%/g, (m, add) => add('crit', n(m[1]))],
  [/making it (\d+)% faster/g, (m, add) => add('meleeHaste', n(m[1]))],
  [
    /(?:to |)(?:do|deal) \+?(\d+) (?:additional )?(?:points? of )?damage\b(?! to | against )/g,
    (m, add) => add('meleeDmg', n(m[1])),
  ],
  [
    /(?:\+(\d+) (?:weapon )?damage|weapon damage \+(\d+))/g,
    (m, add, ctx) => add(ctx.ranged ? 'rangedDmg' : 'meleeDmg', n(m[1] ?? m[2])),
  ],
  // casters
  [/restores? (\d+) mana (?:to the caster )?every 5 sec(?:onds|\.)?/g, (m, add) => add('mp5', n(m[1]))],
  [/(\d+) mana (?:per|every) 5 sec/g, (m, add) => add('mp5', n(m[1]))],
  [/spell critical (?:strike )?chance by (\d+)%/g, (m, add) => add('spellCrit', n(m[1]))],
  // offence
  [/attack power (?:value )?by (\d+)/g, (m, add) => add('ap', n(m[1]))],
  [/attack power \+(\d+)/g, (m, add) => add('ap', n(m[1]))],
  [/\+(\d+) attack power/g, (m, add) => add('ap', n(m[1]))],
  [/\+?(\d+)% attack and casting speed/g, (m, add) => add('haste', n(m[1]))],
  [/(?:add )?(\d+)% critical strike chance/g, (m, add) => add('crit', n(m[1]))],
  [/\+?(\d+)% hit/g, (m, add) => add('hit', n(m[1]))],
  // defence
  [/defense value of an item [^.]*? by (\d+)/g, (m, add) => add('defense', n(m[1]))],
  [
    /defense (?:skill |value )?(?:of the wearer )?(?:is )?(?:increased )?by (\d+)/g,
    (m, add) => add('defense', n(m[1])),
  ],
  [/defense skill by (\d+)/g, (m, add) => add('defense', n(m[1]))],
  [/\+?(\d+) defense(?: skill)?/g, (m, add) => add('defense', n(m[1]))],
  [/defense \+(\d+)/g, (m, add) => add('defense', n(m[1]))],
  [/(\d+)% chance to dodge/g, (m, add) => add('dodge', n(m[1]))],
  [/\+?(\d+)% chance to block/g, (m, add) => add('block', n(m[1]))],
  [/armor (?:value )?by (\d+)/g, (m, add) => add('armor', n(m[1]))],
  [/(\d+) additional armor/g, (m, add) => add('armor', n(m[1]))],
  [/armor \+(\d+)/g, (m, add) => add('armor', n(m[1]))],
  [/\+(\d+) armor/g, (m, add) => add('armor', n(m[1]))],
  // utility
  [/movement speed (?:by )?(\d+)%/g, (m, add) => add('speed', n(m[1]))],
  [/minor movement bonus while mounted/g, (_m, add) => add('mountSpeed', 1)],
  [/\+(\d+) (?:mining|herbalism|skinning|fishing) skill/g, (m, add) => add('gathering', n(m[1]))],
  [/increase threat [^.]*? by (\d+)%/g, (m, add) => add('threat', n(m[1]))],
  [/decrease threat [^.]*? by (\d+)%/g, (m, add) => add('threatDown', n(m[1]))],
  // primary stats, last: "+N Agility", "add 6 to intellect", "Agility of the wearer by 2", "Stamina value by 3", "Agility +5"
  [new RegExp(`\\+?(\\d+) (?:to )?${STAT}`, 'g'), (m, add) => add(PRIMARY[m[2]], n(m[1]))],
  [
    new RegExp(`${STAT}(?: value)?(?: of the (?:wearer|bearer))? (?:by |\\+)(\\d+)`, 'g'),
    (m, add) => add(PRIMARY[m[1]], n(m[2])),
  ],
]

/** Procs and on-hit effects ("chance to …", "often …", "trigger …"): their numbers are not permanent stats. */
const PROC = /\b(?:chance (?:of|to|per hit)|often|trigger|when you)\b/

const SITUATIONAL =
  /\b(?:to beasts|against elementals|to demons|demons|chance (?:of|to)|often|when you|trigger|stealth|death lotus|disarm|deals damage every time you block)\b/

/** Stats of one effect sentence. `ranged` = the enchant sits on a ranged weapon (Blizzard "+N Damage" strings). */
export function parseStats(sentence: string, ranged = false): Stats {
  let s = ` ${sentence.toLowerCase().replace(/\s+/g, ' ')} `
  const out: Stats = {}
  const add = (k: StatKey, v: number) => {
    if (!isFinite(v) || v === 0) return
    out[k] = (out[k] ?? 0) + v
  }
  for (const [re, fn] of RULES) {
    s = s.replace(re, (...args) => {
      const m = args.slice(0, -2) as unknown as RegExpMatchArray
      fn(m, add, { ranged })
      return ' · '
    })
  }
  return out
}

const EFFECT_LINE =
  /^(?:use: )?(?:permanently|attaches|while applied|increase|enchant(?:ed)?:? |enchant a piece|scope|.*\bto all stats\b)/i

/** The effect sentence of a tooltip: the "Use:" line of an item, else the enchant's description line. */
export function effectLine(text: string): string {
  const lines = text.split('\n').map((l) => l.trim())
  const use = lines.find((l) => /^use: /i.test(l))
  if (use) return use.replace(/^use: /i, '')
  const cands = lines.slice(1).filter((l) => EFFECT_LINE.test(l))
  return cands[cands.length - 1] ?? ''
}

const num = (re: RegExp, text: string): number | null => {
  const m = text.match(re)
  return m ? Number(m[1]) : null
}

/** Full effect of a Wowhead tooltip (`/wh/tip/...` text). */
export function parseEffect(tooltip: string, ranged = false): Effect {
  const text = effectLine(tooltip)
  const lower = text.toLowerCase()
  const proc = PROC.test(lower) && !/chance to (?:dodge|block|hit)|critical strike chance|chance to hit/.test(lower)
  const stats = proc ? {} : parseStats(text, ranged)
  const temporary = /for 30 minutes|lasts for 30 minutes/.test(lower)
  const empty = Object.keys(stats).length === 0
  return {
    text,
    stats,
    temporary,
    situational: proc || (SITUATIONAL.test(lower) && (empty || /to beasts|against elementals|demons/.test(lower))),
    unparsed: empty,
    reqLevel: num(/^Requires Level (\d+)$/m, tooltip),
    minItemLevel: num(/usable on items level (\d+) and above/i, tooltip),
    itemLevel: num(/^Item Level (\d+)$/m, tooltip),
  }
}

/** Effect of an enchant already on the gear (Blizzard: "Enchanted: Attack Power +6 and Armor +24"). */
export function parseDisplay(display: string, ranged = false): Effect {
  const text = display.replace(/^Enchanted:\s*/i, '')
  const stats = parseStats(text, ranged)
  return {
    text,
    stats,
    temporary: false,
    situational: false,
    unparsed: Object.keys(stats).length === 0,
    reqLevel: null,
    minItemLevel: null,
    itemLevel: null,
  }
}
