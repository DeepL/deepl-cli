/**
 * Law for `exclude_keys` over random JSON trees: one sync write — translate the
 * partitioned entries, then reconstruct with the excluded ones carried verbatim
 * — leaves every excluded path holding exactly its source value, and every
 * other path holding its translation.
 */
import * as fc from 'fast-check';
import { JsonFormatParser } from '../../src/formats/json';
import { partitionEntries } from '../../src/sync/sync-bucket-walker';
import {
  verbatimEntries,
  withKeyExclusions,
} from '../../src/sync/sync-key-exclusions';
import { fcParams, translationArb } from './arbitraries';

const segmentArb = fc.stringMatching(/^[a-z_$][a-z0-9_]{0,5}$/);

type Tree = { [key: string]: string | Tree };

const treeArb: fc.Arbitrary<Tree> = fc.letrec<{ tree: Tree }>((tie) => ({
  tree: fc.dictionary(
    segmentArb,
    fc.oneof(
      { depthSize: 'small', withCrossShrink: true },
      translationArb,
      tie('tree')
    ),
    { minKeys: 1, maxKeys: 5 }
  ),
})).tree;

function leafPaths(tree: Tree, prefix = ''): string[] {
  return Object.entries(tree).flatMap(([key, value]) => {
    const p = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'string' ? [p] : leafPaths(value, p);
  });
}

describe('exclude_keys property', () => {
  it('should round-trip excluded paths unchanged through a sync write', () => {
    return fc.assert(
      fc.property(
        treeArb,
        fc.array(fc.nat(), { maxLength: 4 }),
        (tree, picks) => {
          const source = JSON.stringify(tree, null, 2) + '\n';
          const paths = leafPaths(tree);
          fc.pre(paths.length > 0);
          const excluded = picks.map((n) => paths[n % paths.length]!);

          const parser = withKeyExclusions(new JsonFormatParser(), excluded);
          const { entries, skippedEntries } = partitionEntries(
            parser.extract(source)
          );
          const translated = entries.map((e) => ({
            ...e,
            translation: `<${e.value}>`,
          }));
          const written = parser.reconstruct(source, [
            ...translated,
            ...verbatimEntries(skippedEntries),
          ]);

          const sourceValues = new Map(
            new JsonFormatParser().extract(source).map((e) => [e.key, e.value])
          );
          const out = new Map(
            new JsonFormatParser().extract(written).map((e) => [e.key, e.value])
          );
          for (const key of sourceValues.keys()) {
            const expected = excluded.includes(key)
              ? sourceValues.get(key)
              : `<${sourceValues.get(key)}>`;
            expect(out.get(key)).toBe(expected);
          }
          expect(out.size).toBe(sourceValues.size);
        }
      ),
      fcParams()
    );
  });
});
