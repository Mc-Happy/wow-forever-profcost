import type { Catalog } from '../../api/types'
import type { LearnInfo } from '../../domain/recipes'
import { Money } from '../format'
import { ItemLink, More } from '../primitives'

/** "Learned from" cell: vendor (hover: where), trainer, recipe item (link + price), or how. */
export function learnedCell(cat: Catalog, li: LearnInfo) {
  if (li.how === 'Vendor')
    return (
      <More detail={`${li.npcName ?? 'vendor'}${li.zone ? `, ${li.zone}` : ''}${li.limited ? ' (limited stock)' : ''}`}>
        Vendor <Money c={li.cost} />
      </More>
    )
  if (li.how === 'Trainer')
    return (
      <>
        Trainer <Money c={li.cost} />
      </>
    )
  if (li.recipeItem)
    return (
      <>
        {li.how}: <ItemLink cat={cat} id={li.recipeItem} />
        {li.unknown ? null : (
          <>
            {' '}
            <Money c={li.cost} />
          </>
        )}
      </>
    )
  return <>{li.how}</>
}
