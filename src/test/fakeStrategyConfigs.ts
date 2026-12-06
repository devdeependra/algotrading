import { randomUUID } from 'node:crypto';
import { DuplicateConfigNameError } from '../db/repositories/strategyConfigs.js';
import type {
  NewStrategyConfig,
  StrategyConfig,
  StrategyConfigPatch,
  StrategyConfigRepository,
} from '../db/repositories/strategyConfigs.js';

export class FakeStrategyConfigRepository implements StrategyConfigRepository {
  readonly configs: StrategyConfig[] = [];

  async create(c: NewStrategyConfig): Promise<StrategyConfig> {
    if (this.configs.some((x) => x.userId === c.userId && x.name === c.name)) throw new DuplicateConfigNameError();
    const now = new Date();
    const cfg: StrategyConfig = { id: randomUUID(), ...c, dryRun: true, createdAt: now, updatedAt: now };
    this.configs.push(cfg);
    return { ...cfg };
  }

  async findById(id: string): Promise<StrategyConfig | null> {
    const c = this.configs.find((x) => x.id === id);
    return c ? { ...c } : null;
  }

  async listByUser(userId: string): Promise<StrategyConfig[]> {
    return this.configs.filter((c) => c.userId === userId).map((c) => ({ ...c })).reverse();
  }

  async listEnabled(): Promise<StrategyConfig[]> {
    return this.configs.filter((c) => c.enabled).map((c) => ({ ...c }));
  }

  async update(id: string, patch: StrategyConfigPatch): Promise<StrategyConfig | null> {
    const c = this.configs.find((x) => x.id === id);
    if (!c) return null;
    if (patch.name !== undefined && this.configs.some((x) => x.id !== id && x.userId === c.userId && x.name === patch.name)) {
      throw new DuplicateConfigNameError();
    }
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) (c as unknown as Record<string, unknown>)[k] = v;
    }
    c.updatedAt = new Date();
    return { ...c };
  }

  async delete(id: string): Promise<boolean> {
    const i = this.configs.findIndex((x) => x.id === id);
    if (i < 0) return false;
    this.configs.splice(i, 1);
    return true;
  }
}
