import { createCommunity } from './community'
import { books } from './releases'
import { tech } from './tech'
import { transport } from './transport'
import { player } from './player'

export const feeds = [...books, ...tech, createCommunity, ...transport, ...player]
