import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluateProject } from './evaluator.ts'
import { normalizeInstrument } from './instrumentNormalization.ts'

test('产品中英文别名映射到稳定乐器名，未知名称只做保守规范化', () => {
  for (const value of ['鼓', '鼓组', 'Drums', 'Drum Kit', 'percussion']) {
    assert.deepEqual(normalizeInstrument(value), { value: 'drums', known: true })
  }
  for (const value of ['大提琴', 'Cello', ' cello ']) {
    assert.deepEqual(normalizeInstrument(value), { value: 'cello', known: true })
  }
  assert.deepEqual(normalizeInstrument('  Glass   Harmonica  '), {
    value: 'glass harmonica',
    known: false,
  })
})

test('Evaluator 与 Requirement Parser 共用别名规范化结果', () => {
  const result = evaluateProject({
    project: {
      title: '别名测试',
      tempo: 90,
      key: 'C minor',
      duration: 10,
      tracks: [{
        id: 'drums',
        name: '鼓组',
        kind: 'midi',
        instrument: '鼓组',
        color: '#ffffff',
        notes: [],
      }],
    },
    constraints: [{
      id: 'require-drums',
      type: 'required_instrument',
      instrument: 'Drum Kit',
    }],
  })
  assert.equal(result.ok, true)
  if (result.ok) assert.equal(result.report.passed, true)
})
