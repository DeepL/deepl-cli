import {
  FormatJsFormatParser,
  isFormatJsExtraction,
} from '../../../src/formats/formatjs';
import type { TranslatedEntry } from '../../../src/formats/format';
import { ValidationError } from '../../../src/utils/errors';

const SOURCE = `{
  "app.greeting": {
    "defaultMessage": "Hello, {name}!",
    "description": "Greeting on the dashboard header"
  },
  "app.save": {
    "defaultMessage": "Save"
  }
}
`;

function translate(
  parser: FormatJsFormatParser,
  content: string,
  translations: Record<string, string>
): TranslatedEntry[] {
  return parser.extract(content).map((e) => ({
    ...e,
    translation: Object.hasOwn(translations, e.key)
      ? translations[e.key]!
      : e.value,
  }));
}

describe('FormatJsFormatParser', () => {
  const parser = new FormatJsFormatParser();

  it('is registered under the formatjs bucket key and claims no extension', () => {
    expect(parser.configKey).toBe('formatjs');
    expect(parser.extensions).toEqual([]);
    expect(parser.sendsEntryContext).toBe(true);
  });

  describe('extract', () => {
    it('extracts only defaultMessage as the translatable value, keyed by id', () => {
      const entries = parser.extract(SOURCE);

      expect(entries.map((e) => [e.key, e.value])).toEqual([
        ['app.greeting', 'Hello, {name}!'],
        ['app.save', 'Save'],
      ]);
      expect(entries.map((e) => e.value)).not.toContain(
        'Greeting on the dashboard header'
      );
    });

    it('uses a string description as the entry context', () => {
      const [greeting, save] = parser.extract(SOURCE);

      expect(greeting!.context).toBe('Greeting on the dashboard header');
      expect(save!.context).toBeUndefined();
    });

    it('serializes an object description as JSON context', () => {
      const entries = parser.extract(
        JSON.stringify({
          title: {
            defaultMessage: 'Title',
            description: { context: 'Page heading', maxLength: 20 },
          },
        })
      );

      expect(entries[0]!.context).toBe(
        '{"context":"Page heading","maxLength":20}'
      );
    });

    it('gives no context for an empty or non-string, non-object description', () => {
      const entries = parser.extract(
        JSON.stringify({
          a: { defaultMessage: 'A', description: '' },
          b: { defaultMessage: 'B', description: 42 },
          c: { defaultMessage: 'C', description: null },
        })
      );

      expect(entries.map((e) => e.context)).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
    });

    it('returns no entries for an empty file or an empty object', () => {
      expect(parser.extract('')).toEqual([]);
      expect(parser.extract('{}\n')).toEqual([]);
    });

    it('tolerates a leading BOM', () => {
      expect(parser.extract('\uFEFF' + SOURCE)).toHaveLength(2);
    });

    it('rejects an entry without a string defaultMessage, naming the id', () => {
      const plain = JSON.stringify({ greeting: 'Hello' });
      expect(() => parser.extract(plain)).toThrow(ValidationError);
      expect(() => parser.extract(plain)).toThrow(/"greeting".*defaultMessage/);
      expect(() => parser.extract(plain)).toThrow(
        expect.objectContaining({
          suggestion: expect.stringContaining('json format'),
        })
      );
      expect(() =>
        parser.extract(JSON.stringify({ x: { description: 'no message' } }))
      ).toThrow(/"x"/);
    });

    it('rejects a top-level array', () => {
      expect(() => parser.extract('[]')).toThrow(ValidationError);
    });

    it('extracts an id named after an Object.prototype member', () => {
      const entries = parser.extract(
        '{"__proto__": {"defaultMessage": "Proto"}, "toString": {"defaultMessage": "Str"}}'
      );

      expect(entries.map((e) => [e.key, e.value])).toEqual([
        ['__proto__', 'Proto'],
        ['toString', 'Str'],
      ]);
    });
  });

  describe('reconstruct', () => {
    it('writes the translation into defaultMessage and keeps the source shape', () => {
      const out = parser.reconstruct(
        SOURCE,
        translate(parser, SOURCE, {
          'app.greeting': 'Hallo, {name}!',
          'app.save': 'Speichern',
        })
      );

      expect(out).toBe(`{
  "app.greeting": {
    "defaultMessage": "Hallo, {name}!",
    "description": "Greeting on the dashboard header"
  },
  "app.save": {
    "defaultMessage": "Speichern"
  }
}
`);
    });

    it('restores the source description over a translated one in the target', () => {
      const target = `{
  "app.greeting": {
    "defaultMessage": "Hallo, {name}!",
    "description": "Begrüßung in der Kopfzeile"
  },
  "app.save": {
    "defaultMessage": "Speichern",
    "description": "Übersetzte Notiz, die es in der Quelle nicht gibt"
  }
}
`;
      const out = parser.reconstruct(
        target,
        translate(parser, SOURCE, {
          'app.greeting': 'Hallo, {name}!',
          'app.save': 'Speichern',
        })
      );
      const data = JSON.parse(out) as Record<string, Record<string, unknown>>;

      expect(data['app.greeting']).toEqual({
        defaultMessage: 'Hallo, {name}!',
        description: 'Greeting on the dashboard header',
      });
      expect(data['app.save']).toEqual({ defaultMessage: 'Speichern' });
    });

    it('keeps an object description and source-location fields verbatim', () => {
      const source = JSON.stringify(
        {
          title: {
            description: { context: 'Page heading', maxLength: 20 },
            defaultMessage: 'Title',
            file: 'src/App.tsx',
            line: 12,
            col: 4,
          },
        },
        null,
        2
      );
      const out = parser.reconstruct(
        source,
        translate(parser, source, { title: 'Titel' })
      );

      expect(out).toBe(source.replace('"Title"', '"Titel"'));
    });

    it('keeps template order, appends new ids and drops ids the source no longer has', () => {
      const target = `{
  "app.save": { "defaultMessage": "Speichern" },
  "app.removed": { "defaultMessage": "Entfernt" }
}
`;
      const out = parser.reconstruct(
        target,
        translate(parser, SOURCE, {
          'app.greeting': 'Hallo, {name}!',
          'app.save': 'Speichern',
        })
      );

      expect(Object.keys(JSON.parse(out) as object)).toEqual([
        'app.save',
        'app.greeting',
      ]);
    });

    it('preserves tab indentation and a missing trailing newline', () => {
      const source =
        '{\n\t"a": {\n\t\t"defaultMessage": "A",\n\t\t"description": "d"\n\t}\n}';
      const out = parser.reconstruct(
        source,
        translate(parser, source, { a: 'Ä' })
      );

      expect(out).toBe(source.replace('"A"', '"Ä"'));
    });

    it('writes an entry that carries no source fields as a bare defaultMessage', () => {
      const out = parser.reconstruct('{}\n', [
        { key: 'added', value: 'Added', translation: 'Hinzugefügt' },
      ]);

      expect(JSON.parse(out)).toEqual({
        added: { defaultMessage: 'Hinzugefügt' },
      });
    });

    it('writes an id named after an Object.prototype member as an own key', () => {
      const source =
        '{"__proto__": {"defaultMessage": "Proto"}, "toString": {"defaultMessage": "Str"}}';
      const out = parser.reconstruct(
        source,
        translate(
          parser,
          source,
          JSON.parse('{"__proto__": "P", "toString": "S"}') as Record<
            string,
            string
          >
        )
      );

      expect(parser.extract(out).map((e) => [e.key, e.value])).toEqual([
        ['__proto__', 'P'],
        ['toString', 'S'],
      ]);
    });

    it('round-trips: extract after reconstruct yields the translations', () => {
      const out = parser.reconstruct(
        SOURCE,
        translate(parser, SOURCE, {
          'app.greeting': 'Hallo, {name}!',
          'app.save': 'Speichern',
        })
      );

      expect(parser.extract(out).map((e) => [e.key, e.value])).toEqual([
        ['app.greeting', 'Hallo, {name}!'],
        ['app.save', 'Speichern'],
      ]);
    });
  });

  describe('extractContext', () => {
    it('returns the description for a key, or undefined', () => {
      expect(parser.extractContext(SOURCE, 'app.greeting')).toBe(
        'Greeting on the dashboard header'
      );
      expect(parser.extractContext(SOURCE, 'app.save')).toBeUndefined();
      expect(parser.extractContext(SOURCE, 'missing')).toBeUndefined();
    });
  });
});

describe('isFormatJsExtraction', () => {
  it.each([
    ['default formatjs extract output', SOURCE],
    [
      'with source locations',
      JSON.stringify({
        a: {
          defaultMessage: 'A',
          description: 'd',
          file: 'src/a.tsx',
          line: 1,
          col: 2,
          start: 10,
          end: 20,
        },
      }),
    ],
    [
      'an object description',
      JSON.stringify({ a: { defaultMessage: 'A', description: { x: 1 } } }),
    ],
    ['a BOM', '\uFEFF' + SOURCE],
  ])('accepts %s', (_label, content) => {
    expect(isFormatJsExtraction(content)).toBe(true);
  });

  it.each([
    ['plain i18next JSON', JSON.stringify({ greeting: 'Hello' })],
    [
      'nested JSON that merely has a defaultMessage key',
      JSON.stringify({ nav: { defaultMessage: 'Home', title: 'Title' } }),
    ],
    [
      'one entry out of shape',
      JSON.stringify({ a: { defaultMessage: 'A' }, b: 'B' }),
    ],
    [
      'a non-string defaultMessage',
      JSON.stringify({ a: { defaultMessage: 1 } }),
    ],
    [
      'a numeric description',
      JSON.stringify({ a: { defaultMessage: 'A', description: 1 } }),
    ],
    ['an empty object', '{}'],
    ['an array', '[{"defaultMessage": "A"}]'],
    ['invalid JSON', '{'],
    ['an empty file', ''],
  ])('rejects %s', (_label, content) => {
    expect(isFormatJsExtraction(content)).toBe(false);
  });
});
