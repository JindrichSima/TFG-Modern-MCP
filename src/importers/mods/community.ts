import { load } from 'cheerio'
import type { SourceImage } from '../types'
import { htmlText, type Feed, type Page } from './shared'

// Ponder covers basic operation. Supplement it with these mechanics and
// worked examples only. Fandom does not identify a matching mod release.
const topics = [
  'Kinetic_Stress',
  'Mechanical_Press',
  'Mechanical_Bearing',
  'Steam_Engine',
  'Contraption',
  'Train',
  'Train_Schedule',
]
const site = 'https://create.fandom.com'
export const createCommunity: Feed = {
  id: 'create-community',
  mod: 'create',
  category: 'create',
  name: 'Create Wiki',
  async load(io) {
    const pages: Page[] = []
    for (const topic of topics) {
      const response = JSON.parse(
        await io.text(site + '/api.php?action=parse&page=' + topic + '&prop=text%7Crevid&format=json'),
      )
      const { title, revid, text } = response.parse
      const $ = load(text['*'])
      const article = $('.mw-parser-output').first()
      article.find('.mw-editsection,.mw-collapsible,.navbox,aside,.toc,sup.reference,style,script').remove()
      const sections: string[] = []
      const images: SourceImage[] = []
      let keep = true
      for (const node of article.children().toArray()) {
        const block = $(node)
        if (node.name === 'h2')
          keep =
            /^(Usage|Creation|Speed|Troubleshooting|Stress Network|Generator Stress Capacities|Component Stress Impacts)$/.test(
              block.text().trim(),
            )
        if (!keep || !/^(?:p|h[2-5]|ul|ol|dl|figure|table)$/.test(node.name)) continue
        for (const img of block.filter('figure').find('img').toArray()) {
          const src = $(img).attr('data-src') || $(img).attr('src')
          if (!src?.startsWith('https://static.wikia.nocookie.net/create_mod/')) continue
          const image = await io.image(
            src,
            block.find('figcaption').text().trim() || $(img).attr('alt') || title,
          )
          if (image) images.push(image)
        }
        if (node.name === 'figure') continue
        block.find('img,noscript,figure').remove()
        const part = htmlText($.html(node))
        if (part) sections.push(part)
      }
      if (!revid || !sections.length) throw new Error('Empty Create article ' + topic)
      pages.push({
        key: topic,
        title,
        url: site + '/wiki/' + topic + '?oldid=' + revid,
        text: sections.join('\n\n'),
        images,
      })
    }
    return pages
  },
}
