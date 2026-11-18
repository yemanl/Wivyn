export type MeterRow = {
  item: string;
  model: string;
  instance: string;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  reservation: number;
  voided?: boolean;
};

export function countUsage(rows: MeterRow[]) {
  const unknown = rows.filter(row => row.inputTokens == null || row.outputTokens == null);
  const inputTokens = rows.reduce((total, row) => total + (row.inputTokens ?? 0), 0);
  const outputTokens = rows.reduce((total, row) => total + (row.outputTokens ?? 0), 0);
  const knownReasoningTokens = rows.reduce((total, row) => total + (row.reasoningTokens ?? 0), 0);
  const reserved = unknown.reduce((total, row) => total + row.reservation, 0);
  return {
    requests: rows.length, inputTokens, outputTokens, knownReasoningTokens,
    exactInputTokens: rows.some(row => row.inputTokens == null) ? null : inputTokens,
    exactOutputTokens: rows.some(row => row.outputTokens == null) ? null : outputTokens,
    exactReasoningTokens: rows.some(row => row.reasoningTokens == null) ? null : knownReasoningTokens,
    unknownUsageRequests: unknown.length, reserved, charged: inputTokens + outputTokens + reserved,
  };
}

export function usageByModel(rows: MeterRow[], models: string[]) {
  return Object.fromEntries(models.map(model => {
    const matching = rows.filter(row => row.model === model);
    return [model, {
      ...countUsage(matching),
      voided: countUsage(matching.filter(row => row.voided)),
      probes: countUsage(matching.filter(row => row.instance === 'upstream-probe')),
    }];
  }));
}
