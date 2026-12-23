import { parentPort } from 'node:worker_threads'
import { GUIDE_IDS } from '../../Data/outcropmap/src/app/site/site'
import { renderContext } from '../../Data/outcropmap/src/app/site/pages'
import { guideMarkdown } from '../../Data/outcropmap/src/app/site/guides'
import { seedFromString } from '../../Data/outcropmap/src/core/random/seed'
import { parseRule } from '../../Data/outcropmap/src/forge/model/rule-parser'
import { anvilTargetWork } from '../../Data/outcropmap/src/forge/model/target-work'
import { actionsForProfile, WORK_MAX, WORK_MIN } from '../../Data/outcropmap/src/forge/model/actions'
import { solve } from '../../Data/outcropmap/src/forge/solver/solve'
import tfc from '../../Data/outcropmap/src/data/tfc-1.20/anvil-recipes.json'
import tfg from '../../Data/outcropmap/src/data/tfg/anvil-recipes.json'
import type { AnvilArgs, AreaArgs, MapArgs, PointArgs } from './index'
import { InputError, probe, nearby, world } from './world'
import { render } from './map'
import { farmPlan, plantRequirements, baseSites } from '../farming/tools'
import type { CatalogArgs, FarmArgs, SiteArgs } from '../farming/schema'

type CatalogueItem = { id: string; recipeId: string; result: { item: string }; rules: string[]; tier: number }

function forge(a: AnvilArgs) {
  if ((a.recipe !== undefined) === (a.rules !== undefined))
    throw new InputError('Provide either a recipe or custom rules.')
  const items: CatalogueItem[] = Object.values(a.profile === 'tfg' ? tfg.recipes : tfc.recipes)
  const key = a.recipe?.toLowerCase().replace(/\s+/g, '_')
  let recipe: CatalogueItem | undefined
  if (key) {
    recipe = items.find((r) => r.recipeId === key || r.id === key)
    if (!recipe) {
      const byProduct = items.filter((r) => r.result.item === key)
      if (byProduct.length === 1) recipe = byProduct[0]
      else {
        const choices = byProduct.length
          ? byProduct
          : items.filter((r) => r.id.includes(key) || r.recipeId.includes(key))
        const ids = choices
          .slice(0, 8)
          .map((r) => r.recipeId)
          .join(', ')
        throw new InputError(
          ids
            ? 'Choose a specific recipe ID from ' + ids
            : 'Recipe unavailable in this profile. You can provide custom rules and a target.',
        )
      }
    }
  }
  if (a.seed !== undefined && !recipe)
    throw new InputError('Calculating a target from the seed requires a specific recipe from the catalog.')
  const computed =
    recipe && a.seed !== undefined ? anvilTargetWork(seedFromString(a.seed), recipe.recipeId) : undefined
  const target = a.target ?? computed
  if (target === undefined)
    throw new InputError('Provide the anvil target or a world seed to calculate the recipe target.')
  const rules = recipe?.rules ?? a.rules!
  const [solution] = solve({
    start: a.start,
    target,
    rules: rules.map(parseRule),
    actions: actionsForProfile(a.profile),
    minValue: WORK_MIN,
    maxValue: WORK_MAX,
    maxSolutions: 1,
  })
  let work = a.start
  const steps = solution?.steps.map(({ id, delta }) => ({ action: id, delta, work: (work += delta) })) ?? []
  return {
    source: 'OutCrop',
    profile: a.profile,
    recipe: recipe?.recipeId ?? null,
    tier: recipe?.tier,
    result: recipe?.result,
    rules,
    start: a.start,
    target,
    target_source: a.target !== undefined ? 'provided' : 'seed',
    solved: !!solution,
    total_steps: steps.length,
    steps,
    ...(computed !== undefined && target !== computed
      ? {
          warning:
            'The supplied anvil target differs from the calculated value. The solution uses the supplied target.',
          calculated_target: computed,
        }
      : {}),
  }
}

type Request =
  | { op: 'get_plant_requirements'; args: CatalogArgs }
  | { op: 'plan_farm'; args: FarmArgs }
  | { op: 'find_base_sites'; args: SiteArgs }
  | { op: 'guides' }
  | { op: 'solve_anvil'; args: AnvilArgs }
  | { op: 'probe_world'; args: PointArgs }
  | { op: 'find_nearby'; args: AreaArgs }
  | { op: 'render_map'; args: MapArgs }

async function run(request: Request) {
  const deadline = performance.now() + 19_000
  switch (request.op) {
    case 'get_plant_requirements':
      return plantRequirements(request.args)
    case 'plan_farm':
      return farmPlan(request.args)
    case 'find_base_sites':
      return baseSites(request.args, deadline)
    case 'guides': {
      const ctx = renderContext({ adsEnabled: false }, true)
      return GUIDE_IDS.map((id) => ({ id, markdown: guideMarkdown(id, ctx) }))
    }
    case 'solve_anvil':
      return { data: forge(request.args) }
    case 'probe_world':
      return { data: probe(world(request.args), request.args) }
    case 'find_nearby':
      return { data: nearby(world(request.args), request.args, deadline) }
    case 'render_map':
      return render(world(request.args), request.args, deadline)
  }
}

parentPort!.on('message', async (msg: Request) => {
  try {
    parentPort!.postMessage({ result: await run(msg) })
  } catch (error) {
    // Unexpected library failures may contain raw world inputs. Never relay those.
    parentPort!.postMessage({
      error: error instanceof InputError ? error.message : 'OutCrop calculation failed.',
    })
  }
})
