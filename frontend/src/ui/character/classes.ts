// Class colours (the in-game palette) and icons for the hero, the paper-doll medallion and the spec ribbon.
export const CLASS_COLOR: Record<number, string> = {
  1: '#C69B6D', // Warrior
  2: '#F48CBA', // Paladin
  3: '#AAD372', // Hunter
  4: '#FFF468', // Rogue
  5: '#FFFFFF', // Priest
  7: '#0070DD', // Shaman
  8: '#3FC7EB', // Mage
  9: '#8788EE', // Warlock
  11: '#FF7C0A', // Druid
}
export const classColor = (id: number) => CLASS_COLOR[id] ?? '#c6af8d'
export const classIcon = (className: string) => `classicon_${className.toLowerCase().replace(/\s+/g, '')}`

/** Large (56px) Wowhead icon. */
export const LARGE_ICON = (icon: string) =>
  `https://wow.zamimg.com/images/wow/icons/large/${encodeURIComponent(icon)}.jpg`
