import { describe, expect, it } from 'vitest'

import {
  activityReducer,
  type ActivityState,
  type RunNode
} from './activity-context'

const lead: RunNode = {
  id: 'msg-1',
  parentId: null,
  kind: 'lead',
  label: 'Lead agent',
  status: 'running'
}
const sub: RunNode = {
  id: 'sub-1',
  parentId: 'msg-1',
  kind: 'subagent',
  label: 'Find X',
  status: 'running'
}

const baseState: ActivityState = {
  isOpen: false,
  isResearchMode: false,
  items: [],
  searchModeLabel: null,
  runNodes: [],
  selectedNodeId: null
}

describe('activityReducer run tree actions', () => {
  it('sets run nodes and selects a node', () => {
    let state = activityReducer(baseState, {
      type: 'SET_RUN_NODES',
      payload: [lead, sub]
    })
    state = activityReducer(state, { type: 'SELECT_NODE', payload: 'sub-1' })

    expect(state.runNodes).toEqual([lead, sub])
    expect(state.selectedNodeId).toBe('sub-1')
  })

  it('keeps the selection while its node stays in the tree', () => {
    const state = activityReducer(
      { ...baseState, runNodes: [lead, sub], selectedNodeId: 'sub-1' },
      { type: 'SET_RUN_NODES', payload: [lead, { ...sub, status: 'done' }] }
    )

    expect(state.selectedNodeId).toBe('sub-1')
  })

  it('clears the selection when its node leaves the tree', () => {
    const state = activityReducer(
      { ...baseState, runNodes: [lead, sub], selectedNodeId: 'sub-1' },
      { type: 'SET_RUN_NODES', payload: [{ ...lead, id: 'msg-2' }] }
    )

    expect(state.selectedNodeId).toBeNull()
  })

  it('clears run nodes and selection on reset', () => {
    const state = activityReducer(
      { ...baseState, runNodes: [lead, sub], selectedNodeId: 'sub-1' },
      { type: 'RESET' }
    )

    expect(state.runNodes).toEqual([])
    expect(state.selectedNodeId).toBeNull()
  })
})
