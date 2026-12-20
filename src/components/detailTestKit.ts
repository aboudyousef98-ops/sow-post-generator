import { vi } from 'vitest';
// Fixtures for the Detail Library tests (web tab, phone screen, App gating).
import { FIXTURE_BOS_WALL } from '../lib/detail/fixtures';
import type { DetailEntry, DetailSpec } from '../lib/detail/spec';

export const SPEC: DetailSpec = FIXTURE_BOS_WALL;

export function makeEntry(over: Partial<DetailEntry> = {}): DetailEntry {
  return {
    id: 'd_0000000000000001',
    title: 'BOS wall with gutter box',
    summary: 'Meter, disconnect and gutter box on one wall.',
    category: 'BOS',
    referenceProject: 'Sample project',
    status: 'ready',
    approved: false,
    author: 'Aboud Yousef',
    createdAt: '2026-12-19T10:00:00.000Z',
    updatedAt: '2026-12-19T10:00:00.000Z',
    rev: 3,
    ...over,
  };
}

export const E_BOS = makeEntry();
export const E_EXT = makeEntry({
  id: 'd_0000000000000002',
  title: 'Exterior conduit run',
  summary: 'Roof drop to AC disconnect.',
  category: 'EXTERNAL',
  referenceProject: 'Lakeview',
  author: 'Omar Rajab',
  approved: true,
  rev: 1,
});
export const E_GEN = makeEntry({ id: 'd_0000000000000003', title: '', summary: '', status: 'generating', rev: 1 });

/** The mock-fn shape every test file gives vi.mock('../lib/detailApi'). */
export const detailApiMock = () => ({
  listDetails: vi.fn(),
  getDetail: vi.fn(),
  createDetail: vi.fn(),
  updateDetail: vi.fn(),
  regenerateDetail: vi.fn(),
  removeDetail: vi.fn(),
  getDetailConfig: vi.fn(),
  getAiKeyStatus: vi.fn(),
  saveAiKey: vi.fn(),
  removeAiKey: vi.fn(),
  testAiKey: vi.fn(),
  detailPhotoUrl: (id: string) => `/photo/${id}`,
  detailThumbUrl: (id: string) => `/thumb/${id}`,
});

/** A clearly fake key, assembled at runtime so no key-like literal sits in the repo. */
export const FAKE_KEY = ['sk', 'ant', 'api03', 'FAKE-not-a-real-key-0000000000000000wxyz'].join('-');
