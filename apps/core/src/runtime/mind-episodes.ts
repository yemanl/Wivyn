import type { TurnRef } from './mind.js';
export type EpisodeBasis = { id: string; createdAt: number; rewound: boolean; turns: readonly TurnRef[] };
export function independentEpisodes(episodes: readonly EpisodeBasis[]): readonly EpisodeBasis[] {
  const chosen: EpisodeBasis[] = [];
  for (const episode of [...episodes].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))) {
    if (!episode.turns.length) continue;
    if (
      chosen.every(
        prior =>
          !prior.turns.some(a => episode.turns.some(b => a.requestId === b.requestId)) &&
          (!prior.turns.some(a => episode.turns.some(b => a.conversationId === b.conversationId)) ||
            Math.abs(prior.createdAt - episode.createdAt) >= 21600000),
      )
    )
      chosen.push(episode);
  }
  return chosen;
}
export const reflectionPositions = (turns: readonly TurnRef[]) =>
  JSON.stringify(
    [...new Set(turns.map(turn => JSON.stringify([turn.conversationId, turn.requestId])))]
      .sort()
      .map(value => JSON.parse(value) as [string, string]),
  );
