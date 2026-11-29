const collapseInstrumentKey = (value: string): string =>
  value.trim().normalize('NFKC').toLowerCase().replace(/[\s_-]+/g, '')

const INSTRUMENT_ALIASES = {
  felt_piano: ['felt_piano', 'felt piano', 'piano', '毛毡钢琴', '钢琴'],
  glass_bell: ['glass_bell', 'glass bell', '玻璃钟琴', '钟琴'],
  cello: ['cello', '大提琴'],
  string_ensemble: ['string_ensemble', 'string ensemble', 'strings', '弦乐群'],
  sub_bass: ['sub_bass', 'sub bass', '低音 sub'],
  granular_pad: ['granular_pad', 'granular pad', '颗粒铺底'],
  synth_lead: ['synth_lead', 'synth lead', '合成主音'],
  brass: ['brass', '铜管'],
  airy_voice: ['airy_voice', 'airy voice', '气声人声'],
  drums: ['drums', 'drum', 'drum kit', 'percussion', '鼓', '鼓组', '打击乐'],
} as const

const CANONICAL_BY_ALIAS = new Map<string, string>()
for (const [canonical, aliases] of Object.entries(INSTRUMENT_ALIASES)) {
  for (const alias of aliases) CANONICAL_BY_ALIAS.set(collapseInstrumentKey(alias), canonical)
}

export const knownInstrumentAliases = Object.freeze(
  Object.values(INSTRUMENT_ALIASES).flat(),
)

export type NormalizedInstrument = Readonly<{
  value: string
  known: boolean
}>

/** Parser 与 Evaluator 共用的稳定乐器名；未知名称只做 Unicode、大小写和空白规范化。 */
export function normalizeInstrument(value: string): NormalizedInstrument {
  const trimmed = value.trim().normalize('NFKC')
  const canonical = CANONICAL_BY_ALIAS.get(collapseInstrumentKey(trimmed))
  return canonical === undefined
    ? { value: trimmed.toLowerCase().replace(/\s+/g, ' '), known: false }
    : { value: canonical, known: true }
}
