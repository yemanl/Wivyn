import { VineError, type Call, type Implementation } from '@wivyn/accord';

/** Routes each call to the Vine it names. Vines are found by name only; the host knows nothing about features. */
export function createHost(vines: readonly Implementation[]) {
  const byName = new Map(vines.map(vine => [vine.name, vine]));
  if (byName.size !== vines.length) throw new Error('Two Vines share a name.');
  return {
    call({ vine, method, input }: Call) {
      const target = byName.get(vine);
      if (!target) throw new VineError('unknown_vine');
      return target.call(method, input);
    },
  };
}
