import type { NewSignal, Run, RunFinish, RunRepository, RunTrigger, SignalFilter, StoredSignal } from '../db/repositories/runs.js';

export class FakeRunRepository implements RunRepository {
  readonly runs: Run[] = [];
  readonly signals: StoredSignal[] = [];
  private nextRunId = 1;
  private nextSignalId = 1;

  async start(configId: string, trigger: RunTrigger): Promise<Run> {
    const run: Run = {
      id: this.nextRunId++,
      configId,
      startedAt: new Date(),
      finishedAt: null,
      status: 'RUNNING',
      trigger,
      candlesFetched: null,
      signalType: null,
      errorCode: null,
      errorMessage: null,
    };
    this.runs.push(run);
    return { ...run };
  }

  async finish(id: number, result: RunFinish): Promise<void> {
    const r = this.runs.find((x) => x.id === id);
    if (!r) return;
    r.finishedAt = new Date();
    r.status = result.status;
    r.candlesFetched = result.candlesFetched ?? null;
    r.signalType = result.signalType ?? null;
    r.errorCode = result.errorCode ?? null;
    r.errorMessage = result.errorMessage ?? null;
  }

  async findRunning(configId: string): Promise<Run | null> {
    const r = [...this.runs].reverse().find((x) => x.configId === configId && x.status === 'RUNNING');
    return r ? { ...r } : null;
  }

  async listByConfig(configId: string, limit = 50): Promise<Run[]> {
    return this.runs.filter((r) => r.configId === configId).map((r) => ({ ...r })).reverse().slice(0, limit);
  }

  async latestByConfigs(configIds: string[]): Promise<Map<string, Run>> {
    const out = new Map<string, Run>();
    for (const id of configIds) {
      const r = [...this.runs].reverse().find((x) => x.configId === id);
      if (r) out.set(id, { ...r });
    }
    return out;
  }

  async addSignal(s: NewSignal): Promise<StoredSignal | null> {
    if (this.signals.some((x) => x.configId === s.configId && x.signalKey === s.signalKey)) return null;
    const stored: StoredSignal = { id: this.nextSignalId++, ...s, generatedAt: new Date(), acknowledgedAt: null };
    this.signals.push(stored);
    return { ...stored };
  }

  async listSignals(filter: SignalFilter): Promise<StoredSignal[]> {
    return this.signals
      .filter((s) => !filter.userId || s.userId === filter.userId)
      .filter((s) => !filter.configId || s.configId === filter.configId)
      .filter((s) => !filter.unacknowledgedOnly || s.acknowledgedAt === null)
      .map((s) => ({ ...s }))
      .reverse()
      .slice(0, filter.limit ?? 100);
  }

  async findSignal(id: number): Promise<StoredSignal | null> {
    const s = this.signals.find((x) => x.id === id);
    return s ? { ...s } : null;
  }

  async acknowledgeSignal(id: number): Promise<StoredSignal | null> {
    const s = this.signals.find((x) => x.id === id);
    if (!s) return null;
    s.acknowledgedAt ??= new Date();
    return { ...s };
  }

  async countUnacknowledged(userId: string): Promise<number> {
    return this.signals.filter((s) => s.userId === userId && s.acknowledgedAt === null).length;
  }
}
