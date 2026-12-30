export type GraphScope = 'global' | 'local'

export interface GraphSnapshot {
  nodeCount: number
  edgeCount: number
  edges: Uint32Array
  degrees: Uint32Array
  existing: Uint8Array
  paths: string[]
  labels: string[]
  tags: string[][]
  pathToIndex: Map<string, number>
  adjOffsets: Uint32Array
  adjTargets: Uint32Array
}

export interface GraphSubgraph {
  nodeCount: number
  edgeCount: number
  links: Uint32Array
  degrees: Uint32Array
  existing: Uint8Array
  paths: string[]
  labels: string[]
  tags: string[][]
  nodeIds: Uint32Array
  adjOffsets: Uint32Array
  adjTargets: Uint32Array
  edgeAdjOffsets: Uint32Array
  edgeAdjLinks: Uint32Array
  activeIndex: number
}

export interface GraphFilters {
  showOrphans: boolean
  showUnresolved: boolean
  showArrows: boolean
  query: string
}

export interface GraphForces {
  repulsion: number
  linkDistance: number
  linkSpring: number
  gravity: number
}

export interface GraphColorGroup {
  id: string
  query: string
  color: string
}

export interface GraphSharedPrefs {
  showOrphans: boolean
  showUnresolved: boolean
  showArrows: boolean
  textFadeThreshold: number
  localDepth: number
  forces: GraphForces
  colorGroups: GraphColorGroup[]
}

export const DEFAULT_GRAPH_FORCES: GraphForces = {
  repulsion: 1.6,
  linkDistance: 24,
  linkSpring: 0.9,
  gravity: 0.22,
}

export function createDefaultGraphPrefs(): GraphSharedPrefs {
  return {
    showOrphans: true,
    showUnresolved: true,
    showArrows: false,
    textFadeThreshold: 0,
    localDepth: 2,
    forces: { ...DEFAULT_GRAPH_FORCES },
    colorGroups: [],
  }
}

export interface GraphTheme {
  isDark: boolean
  bgApp: string
  bgPaper: string
  bgElevated: string
  ink: string
  inkMuted: string
  accent: string
  link: string
  border: string
  fontUi: string
}

export interface GraphStats {
  nodeCount: number
  edgeCount: number
  totalNodes: number
  totalEdges: number
  settled: boolean
  fpsCap: number
}

export interface SubgraphOptions {
  scope: GraphScope
  activePath: string | null
  depth: number
  filters: GraphFilters
}
