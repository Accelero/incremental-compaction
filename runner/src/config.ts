import { parseConfig, type Config } from '../../pi-plugins/incremental-compaction/src/config.ts';
import { parseConfig as parseFileTools, type Config as FileToolsConfig } from '../../pi-plugins/shell-file-tools/src/config.ts';
export interface Condition {
  id: string;
  provider: string;
  model: string;
  reasoning: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  temperature?: number | null;
  compaction: Config;
  tools: string[];
  timeoutSeconds: number;
  fixture?: boolean;
  nativeCompaction?: boolean;
  recordContents?: boolean;
  exportContents?: boolean;
  fileTools?: FileToolsConfig;
}
export interface Task { id: string; repo: string; prompts: string[] }
export interface Suite { version: 1; id: string; repetitions: number; tasks: Task[]; conditions: Condition[] }
export function parseSuite(value: unknown): Suite {
  const s = structuredClone(value) as Suite;
  const id = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(v);
  if (!s || s.version !== 1 || !id(s.id)) throw new Error('Invalid suite version or ID');
  if (!Number.isSafeInteger(s.repetitions) || s.repetitions < 1 || s.repetitions > 100) throw new Error('repetitions must be 1..100');
  if (!Array.isArray(s.tasks) || !s.tasks.length || !Array.isArray(s.conditions) || !s.conditions.length) throw new Error('Tasks and conditions are required');
  for (const t of s.tasks) {
    if (!t || !id(t.id) || typeof t.repo !== 'string' || !t.repo || !Array.isArray(t.prompts) || !t.prompts.length || t.prompts.some(p => typeof p !== 'string' || !p.trim())) throw new Error('Invalid task');
  }
  for (const c of s.conditions) {
    if (!c || !id(c.id) || typeof c.provider !== 'string' || !c.provider || typeof c.model !== 'string' || !c.model) throw new Error('Invalid condition');
    if (!['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(c.reasoning)) throw new Error('Invalid reasoning');
    if (c.temperature !== undefined && c.temperature !== null && (!Number.isFinite(c.temperature) || c.temperature < 0 || c.temperature > 2)) throw new Error('Invalid temperature');
    if (c.nativeCompaction !== undefined && typeof c.nativeCompaction !== 'boolean') throw new Error('Invalid nativeCompaction');
    if (c.fixture !== undefined && typeof c.fixture !== 'boolean') throw new Error('Invalid fixture flag');
    for (const key of ['recordContents', 'exportContents'] as const) if (c[key] !== undefined && typeof c[key] !== 'boolean') throw new Error(`Invalid ${key}`);
    if (c.exportContents && !c.recordContents) throw new Error('exportContents requires recordContents');
    if (!Number.isSafeInteger(c.timeoutSeconds) || c.timeoutSeconds < 1 || c.timeoutSeconds > 86400) throw new Error('Invalid timeout');
    if (!Array.isArray(c.tools) || c.tools.some(t => !['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'].includes(t))) throw new Error('Invalid tools');
    if (c.temperature === undefined) c.temperature = 0;
    c.compaction = parseConfig(c.compaction);
    if (c.fileTools !== undefined) c.fileTools = parseFileTools(c.fileTools);
    for (const block of c.compaction.pipeline) if (block.type === 'llm' && block.temperature === undefined) block.temperature = 0;
    if (c.fixture && (c.provider !== 'experiment-fixture' || c.model !== 'fixture')) throw new Error('Fixture conditions require the fixture model');
  }
  for (const items of [s.tasks, s.conditions]) if (new Set(items.map(t => t.id)).size !== items.length) throw new Error('Duplicate IDs');
  return structuredClone(s);
}
